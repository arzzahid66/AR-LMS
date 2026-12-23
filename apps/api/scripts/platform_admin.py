"""Super admin bootstrap CLI (there is no signup endpoint). Runs as the owner role.

    FSS_SUPERADMIN_PASSWORD=... python -m scripts.platform_admin create someone@example.com
    python -m scripts.platform_admin totp someone@example.com     # dev only (APP_ENV=local)

`create` stores an argon2 password hash and a fresh TOTP secret and prints the secret and the
otpauth:// URI ONCE (scan it into an authenticator app). 2FA is mandatory on every login.
"""

import asyncio
import os
import sys

from argon2 import PasswordHasher
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from app.core.passwords import password_problem
from app.platform.security import current_step, new_totp_secret, otpauth_uri, totp_code


async def upsert_super_admin(
    conn: AsyncConnection, email: str, password: str, totp_secret: str, *, reset: bool = False
) -> bool:
    """Insert a super admin; returns False when the email already exists (unless reset)."""
    email = email.strip().lower()
    hashed = PasswordHasher().hash(password)
    if reset:
        result = await conn.execute(
            text(
                "INSERT INTO super_admins (email, password_hash, totp_secret)"
                " VALUES (:e, :h, :t) ON CONFLICT (email) DO UPDATE SET password_hash ="
                " EXCLUDED.password_hash, totp_secret = EXCLUDED.totp_secret,"
                " totp_confirmed_at = NULL, last_totp_step = NULL, failed_login_count = 0,"
                " locked_until = NULL, token_version = super_admins.token_version + 1"
            ),
            {"e": email, "h": hashed, "t": totp_secret},
        )
    else:
        result = await conn.execute(
            text(
                "INSERT INTO super_admins (email, password_hash, totp_secret)"
                " VALUES (:e, :h, :t) ON CONFLICT DO NOTHING"
            ),
            {"e": email, "h": hashed, "t": totp_secret},
        )
    return bool(result.rowcount)


def _engine() -> AsyncEngine:
    url = os.environ.get("MIGRATION_DATABASE_URL", "")
    if not url:
        raise SystemExit("MIGRATION_DATABASE_URL is not set (owner role connection)")
    return create_async_engine(url)


async def create(email: str) -> None:
    password = os.environ.get("FSS_SUPERADMIN_PASSWORD", "")
    problem = password_problem(password, email.split("@")[0])
    if problem:
        raise SystemExit(f"set FSS_SUPERADMIN_PASSWORD: {problem}")
    secret = new_totp_secret()
    engine = _engine()
    try:
        async with engine.begin() as conn:
            created = await upsert_super_admin(conn, email, password, secret)
    finally:
        await engine.dispose()
    if not created:
        raise SystemExit(f"{email} already exists; nothing changed")
    print(f"super admin created: {email.strip().lower()}")
    print(f"TOTP secret (shown once): {secret}")
    print(f"otpauth URI: {otpauth_uri(email.strip().lower(), secret)}")


async def show_code(email: str) -> None:
    if os.environ.get("APP_ENV") != "local":
        raise SystemExit("refusing: printing TOTP codes is for APP_ENV=local only")
    engine = _engine()
    try:
        async with engine.connect() as conn:
            secret = (
                await conn.execute(
                    text("SELECT totp_secret FROM super_admins WHERE email = :e"),
                    {"e": email.strip().lower()},
                )
            ).scalar_one_or_none()
    finally:
        await engine.dispose()
    if secret is None:
        raise SystemExit("no such super admin")
    print(totp_code(secret, current_step()))


def main() -> None:
    if len(sys.argv) != 3 or sys.argv[1] not in ("create", "totp"):
        raise SystemExit(__doc__)
    asyncio.run((create if sys.argv[1] == "create" else show_code)(sys.argv[2]))


if __name__ == "__main__":
    main()
