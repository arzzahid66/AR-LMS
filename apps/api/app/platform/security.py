"""Super admin authentication: TOTP (RFC 6238), platform tokens and the per-request context.

Platform tokens use their own secret and audiences; a school token (other secret, no `aud`)
is refused here and a platform token is refused by the school API (no `tid` claim, other
secret). The password step returns a short-lived challenge, never an access token.
"""

import base64
import hashlib
import hmac
import json
import secrets
import struct
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Annotated, Any
from uuid import UUID, uuid4

import jwt
from fastapi import Depends, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.core.tenancy import client_ip, set_platform_context
from app.core.tokens import LEEWAY_SECONDS
from app.platform.config import get_platform_settings

ALGORITHM = "HS256"
AUD_ACCESS = "fss-platform"
AUD_CHALLENGE = "fss-platform-2fa"
TOTP_STEP_SECONDS = 30
TOTP_DIGITS = 6
ISSUER = "FSS LMS Platform"


# ---- TOTP ----


def new_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def totp_code(secret: str, step: int) -> str:
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    digest = hmac.new(key, struct.pack(">Q", step), hashlib.sha1).digest()  # noqa: S324 (RFC 6238)
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(value % 10**TOTP_DIGITS).zfill(TOTP_DIGITS)


def current_step(now: float | None = None) -> int:
    return int((time.time() if now is None else now) // TOTP_STEP_SECONDS)


def matching_step(
    secret: str, code: str, after_step: int | None, now: float | None = None
) -> int | None:
    """The accepted time step (current +-1) whose code matches and is newer than the last
    accepted step (a code works once), or None."""
    step = current_step(now)
    for candidate in (step - 1, step, step + 1):
        if after_step is not None and candidate <= after_step:
            continue
        if hmac.compare_digest(totp_code(secret, candidate), code):
            return candidate
    return None


def otpauth_uri(email: str, secret: str) -> str:
    return f"otpauth://totp/{ISSUER}:{email}?secret={secret}&issuer={ISSUER.replace(' ', '%20')}"


# ---- Tokens ----


def _encode(claims: dict[str, Any]) -> str:
    key = get_platform_settings().platform_jwt_secret.get_secret_value()
    return jwt.encode(claims, key, algorithm=ALGORITHM)


def create_challenge_token(admin_id: UUID) -> tuple[str, int]:
    lifetime = get_platform_settings().challenge_token_minutes * 60
    now = int(time.time())
    claims = {
        "sub": str(admin_id),
        "aud": AUD_CHALLENGE,
        "jti": str(uuid4()),
        "iat": now,
        "exp": now + lifetime,
    }
    return _encode(claims), lifetime


def create_access_token(admin_id: UUID, version: int) -> tuple[str, int]:
    lifetime = get_platform_settings().access_token_minutes * 60
    now = int(time.time())
    claims = {
        "sub": str(admin_id),
        "aud": AUD_ACCESS,
        "jti": str(uuid4()),
        "iat": now,
        "exp": now + lifetime,
        "ver": version,
    }
    return _encode(claims), lifetime


def _decode(token: str, audience: str, required: list[str]) -> dict[str, Any] | None:
    try:
        claims: dict[str, Any] = jwt.decode(
            token,
            get_platform_settings().platform_jwt_secret.get_secret_value(),
            algorithms=[ALGORITHM],
            audience=audience,
            options={"require": ["sub", "aud", "jti", "iat", "exp", *required]},
            leeway=LEEWAY_SECONDS,
        )
        UUID(str(claims["sub"]))
        return claims
    except (jwt.InvalidTokenError, ValueError, TypeError):
        return None


def decode_challenge_token(token: str) -> UUID | None:
    claims = _decode(token, AUD_CHALLENGE, [])
    return UUID(str(claims["sub"])) if claims else None


def decode_access_token(token: str) -> tuple[UUID, int] | None:
    claims = _decode(token, AUD_ACCESS, ["ver"])
    return (UUID(str(claims["sub"])), int(claims["ver"])) if claims else None


# ---- Per-request context ----


@dataclass
class PlatformDB:
    session: AsyncSession
    admin_id: UUID
    admin_email: str
    ip: str

    async def scope(self, tenant_id: UUID | None) -> None:
        """Write on behalf of one school (audit_log trigger runs under that school's RLS)."""
        await set_platform_context(self.session, self.admin_id, tenant_id, self.ip)

    async def audit(
        self,
        action: str,
        *,
        tenant_id: UUID | None = None,
        target: str | None = None,
        before: dict[str, Any] | None = None,
        after: dict[str, Any] | None = None,
        reason: str | None = None,
    ) -> None:
        """One platform_audit_log row. Callers pass no secrets (passwords, TOTP, tokens)."""
        await self.session.execute(
            text(
                "INSERT INTO platform_audit_log (actor_id, actor_email, action, target_tenant_id,"
                " target, before, after, reason, ip) VALUES (:actor, :email, :action, :tenant,"
                " :target, CAST(:before AS jsonb), CAST(:after AS jsonb), :reason,"
                " CAST(nullif(:ip, '') AS inet))"
            ),
            {
                "actor": self.admin_id,
                "email": self.admin_email,
                "action": action,
                "tenant": tenant_id,
                "target": target,
                "before": json.dumps(before, default=str) if before is not None else None,
                "after": json.dumps(after, default=str) if after is not None else None,
                "reason": reason,
                "ip": self.ip,
            },
        )


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=401, detail="not authenticated", headers={"WWW-Authenticate": "Bearer"}
    )


async def platform_db(request: Request) -> AsyncIterator[PlatformDB]:
    """One transaction per request for an authenticated, active super admin."""
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    decoded = decode_access_token(token.strip()) if scheme.lower() == "bearer" else None
    if decoded is None:
        raise _unauthorized()
    admin_id, version = decoded
    async with get_sessionmaker(request)() as session, session.begin():
        row = (
            await session.execute(
                text("SELECT email, status, token_version FROM super_admins WHERE id = :id"),
                {"id": admin_id},
            )
        ).first()
        if row is None or row.status != "active" or row.token_version != version:
            raise _unauthorized()
        ip = client_ip(request)
        await set_platform_context(session, admin_id, None, ip)
        yield PlatformDB(session=session, admin_id=admin_id, admin_email=row.email, ip=ip)


CurrentPlatformDB = Annotated[PlatformDB, Depends(platform_db, scope="function")]


async def login_session(request: Request) -> AsyncIterator[AsyncSession]:
    """Unauthenticated transaction (login steps)."""
    async with get_sessionmaker(request)() as session, session.begin():
        yield session


LoginSession = Annotated[AsyncSession, Depends(login_session, scope="function")]
