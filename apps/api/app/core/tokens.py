"""Access tokens (JWT HS256, short-lived, bound to one school) and opaque tokens.

Opaque tokens (refresh, password reset) are random 256-bit values; only their SHA-256 is
stored, so a DB leak doesn't hand out sessions or reset links.
"""

import hashlib
import secrets
import time
from dataclasses import dataclass
from uuid import UUID, uuid4

import jwt

from app.core.config import get_settings

ALGORITHM = "HS256"
LEEWAY_SECONDS = 10  # server clocks drift: a token just issued must not be "not yet valid"
REQUIRED_CLAIMS = ["sub", "tid", "jti", "iat", "exp", "ver"]


@dataclass(frozen=True)
class AccessClaims:
    user_id: UUID
    tenant_id: UUID
    version: int


def create_access_token(user_id: UUID, tenant_id: UUID, version: int) -> tuple[str, int]:
    """(token, lifetime in seconds)."""
    settings = get_settings()
    lifetime = settings.access_token_minutes * 60
    now = int(time.time())
    claims = {
        "sub": str(user_id),
        "tid": str(tenant_id),
        "jti": str(uuid4()),
        "iat": now,
        "exp": now + lifetime,
        "ver": version,
    }
    token = jwt.encode(claims, settings.jwt_secret.get_secret_value(), algorithm=ALGORITHM)
    return token, lifetime


def decode_access_token(token: str) -> AccessClaims | None:
    """Verified claims, or None for any invalid, expired or malformed token."""
    try:
        claims = jwt.decode(
            token,
            get_settings().jwt_secret.get_secret_value(),
            algorithms=[ALGORITHM],
            options={"require": REQUIRED_CLAIMS},
            leeway=LEEWAY_SECONDS,
        )
        return AccessClaims(
            user_id=UUID(str(claims["sub"])),
            tenant_id=UUID(str(claims["tid"])),
            version=int(claims["ver"]),
        )
    except (jwt.InvalidTokenError, ValueError, TypeError):
        return None


def new_opaque_token() -> tuple[str, str]:
    """(token for the client, SHA-256 hex to store)."""
    token = secrets.token_urlsafe(32)
    return token, hash_opaque_token(token)


def hash_opaque_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()
