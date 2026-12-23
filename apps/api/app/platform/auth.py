"""Super admin login: password step -> TOTP step (2FA is mandatory) -> access token.

There is no signup: super admins are created by `python -m scripts.platform_admin`, which
prints the TOTP secret once. Failures never say which factor was wrong; five bad attempts
(password or code) lock the account for a while. Argon2 runs off the event loop.
"""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.passwords import MAX_LENGTH, burn_verify_time, verify_password_async
from app.core.schemas import ApiError
from app.core.tenancy import client_ip, set_platform_context
from app.platform.config import get_platform_settings
from app.platform.security import (
    CurrentPlatformDB,
    LoginSession,
    PlatformDB,
    create_access_token,
    create_challenge_token,
    decode_challenge_token,
    matching_step,
)

router = APIRouter(prefix="/platform/v1/auth", tags=["platform-auth"])

INVALID = "invalid credentials"
LOCKED = "too many failed attempts, try again later"
FAILURES: dict[int | str, dict[str, object]] = {
    401: {"model": ApiError, "description": "Invalid credentials or code"},
    429: {"model": ApiError, "description": "Account temporarily locked"},
}


class LoginRequest(BaseModel):
    email: Annotated[str, Field(min_length=3, max_length=254)]
    password: Annotated[str, Field(min_length=1, max_length=MAX_LENGTH)]


class Challenge(BaseModel):
    challenge_token: str
    expires_in: int  # seconds
    next: Literal["totp"] = "totp"


class TotpRequest(BaseModel):
    challenge_token: Annotated[str, Field(min_length=1, max_length=2000)]
    code: Annotated[str, Field(pattern=r"^\d{6}$")]


class PlatformToken(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"  # noqa: S105 (OAuth token type, not a secret)
    expires_in: int


class AdminMe(BaseModel):
    id: UUID
    email: str


def _fail(status: int, detail: str) -> JSONResponse:
    """An error that still COMMITS the transaction (the failed-attempt counter)."""
    return JSONResponse(status_code=status, content={"detail": detail})


async def _count_failure(
    s: AsyncSession, admin_id: UUID, email: str, request: Request, what: str
) -> None:
    """Count a failed attempt and write it (and a lockout) to platform_audit_log. No password
    or code is stored."""
    settings = get_platform_settings()
    locked = (
        await s.execute(
            text(
                "UPDATE super_admins SET"
                " locked_until = CASE WHEN failed_login_count + 1 >= :max"
                "   THEN now() + make_interval(mins => :mins) ELSE locked_until END,"
                " failed_login_count = CASE WHEN failed_login_count + 1 >= :max THEN 0"
                "   ELSE failed_login_count + 1 END WHERE id = :id"
                " RETURNING (locked_until > now()) AS locked"
            ),
            {"max": settings.max_failed_logins, "mins": settings.lockout_minutes, "id": admin_id},
        )
    ).scalar_one()
    db = PlatformDB(session=s, admin_id=admin_id, admin_email=email, ip=client_ip(request))
    await db.audit("admin.login_failed", target=what)
    if locked:
        await db.audit("admin.locked", target=what)


@router.post("/login", operation_id="platformLogin", response_model=Challenge, responses=FAILURES)
async def login(
    body: LoginRequest, session: LoginSession, request: Request
) -> Challenge | JSONResponse:
    """Step 1: email + password. Returns a 5-minute challenge for the TOTP step."""
    row = (
        await session.execute(
            text(
                "SELECT id, email, password_hash, status, (locked_until > now()) AS locked"
                " FROM super_admins WHERE email = lower(:email)"
            ),
            {"email": body.email.strip()},
        )
    ).first()
    if row is None:
        await burn_verify_time(body.password)
        return _fail(401, INVALID)
    if row.locked:
        return _fail(429, LOCKED)
    if not await verify_password_async(row.password_hash, body.password):
        await _count_failure(session, row.id, row.email, request, "password")
        return _fail(401, INVALID)
    if row.status != "active":
        return _fail(401, INVALID)
    token, lifetime = create_challenge_token(row.id)
    return Challenge(challenge_token=token, expires_in=lifetime)


@router.post("/totp", operation_id="platformTotp", response_model=PlatformToken, responses=FAILURES)
async def totp(
    body: TotpRequest, session: LoginSession, request: Request
) -> PlatformToken | JSONResponse:
    """Step 2: the 6-digit authenticator code. A code works once."""
    admin_id = decode_challenge_token(body.challenge_token)
    if admin_id is None:
        return _fail(401, INVALID)
    row = (
        await session.execute(
            text(
                "SELECT id, email, totp_secret, last_totp_step, token_version, status,"
                " (locked_until > now()) AS locked FROM super_admins WHERE id = :id FOR UPDATE"
            ),
            {"id": admin_id},
        )
    ).first()
    if row is None or row.status != "active":
        return _fail(401, INVALID)
    if row.locked:
        return _fail(429, LOCKED)
    step = matching_step(row.totp_secret, body.code, row.last_totp_step)
    if step is None:
        await _count_failure(session, row.id, row.email, request, "totp")
        return _fail(401, INVALID)
    await session.execute(
        text(
            "UPDATE super_admins SET last_totp_step = :step, failed_login_count = 0,"
            " locked_until = NULL, last_login_at = now(),"
            " totp_confirmed_at = coalesce(totp_confirmed_at, now()) WHERE id = :id"
        ),
        {"step": step, "id": row.id},
    )
    ip = client_ip(request)
    await set_platform_context(session, row.id, None, ip)
    await PlatformDB(session=session, admin_id=row.id, admin_email=row.email, ip=ip).audit(
        "admin.login"
    )
    access, lifetime = create_access_token(row.id, row.token_version)
    return PlatformToken(access_token=access, expires_in=lifetime)


@router.get("/me", operation_id="platformMe", responses={401: FAILURES[401]})
async def me(db: CurrentPlatformDB) -> AdminMe:
    return AdminMe(id=db.admin_id, email=db.admin_email)


@router.post("/logout", status_code=204, operation_id="platformLogout")
async def logout(db: CurrentPlatformDB) -> None:
    """Ends every session of this super admin (bumps the token version)."""
    await db.session.execute(
        text("UPDATE super_admins SET token_version = token_version + 1 WHERE id = :id"),
        {"id": db.admin_id},
    )
    await db.audit("admin.logout")
