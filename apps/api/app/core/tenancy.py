"""Tenant resolution, authentication and the per-request tenant transaction.

RULES R1.3, R2; docs/DB-ARCHITECTURE.md §2.

Every school request runs inside ONE transaction that starts with
`set_config('app.tenant_id' | 'app.user_id' | 'app.client_ip', value, true)`. The `true`
makes them transaction-local (SET LOCAL), so with PgBouncer in transaction mode nothing
carries over to the next request on the same server connection. Never use session-level SET.

Auth by default (security T1): `CurrentTenantDB` requires a valid access token whose `tid`
is the school resolved from the host, for an active user whose token version matches, and
who doesn't have to change their password first. Public routes must opt in explicitly with
`PublicTenantDB`; `PasswordChangeTenantDB` additionally lets a must-change user through.
"""

import ipaddress
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from enum import Enum
from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.core.tokens import decode_access_token

DEV_TENANT_HEADER = "x-tenant"

# Actor for writes made before anyone is authenticated (failed-login counters, reset-link
# requests). Real users are uuidv7 and can never collide with it.
ANONYMOUS_ACTOR = UUID("00000000-0000-0000-0000-000000000000")
# Actor for writes made by background jobs (the nightly fee check).
SYSTEM_ACTOR = UUID("00000000-0000-0000-0000-00000000fee5")


class Auth(Enum):
    PUBLIC = "public"
    USER = "user"
    USER_MUST_CHANGE_OK = "user_must_change_ok"  # must_change_password allowed


@dataclass(frozen=True)
class TenantDB:
    tenant_id: UUID
    user_id: UUID | None  # None only on public routes
    session: AsyncSession


def request_host(request: Request) -> str:
    """The host to resolve: Host header without port, lowercased; X-Tenant only in dev mode."""
    settings = get_settings()
    slug = request.headers.get(DEV_TENANT_HEADER)
    if settings.dev_mode and slug:
        return f"{slug.strip().lower()}.localhost"
    host = request.headers.get("host", "").strip().lower()
    if not host.endswith("]"):  # leave bracketed IPv6 literals alone
        host = host.rsplit(":", 1)[0]
    return host.rstrip(".")


def client_ip(request: Request) -> str:
    """Peer address for audit_log.ip ('' if not an IP). Proxy headers are not trusted yet."""
    host = request.client.host if request.client else ""
    try:
        return str(ipaddress.ip_address(host))
    except ValueError:
        return ""


async def act_as(session: AsyncSession, user_id: UUID) -> None:
    """Set the acting user (audit stamping) for the rest of this transaction."""
    await session.execute(
        text("SELECT set_config('app.user_id', :user_id, true)"), {"user_id": str(user_id)}
    )


async def set_audit_reason(session: AsyncSession, reason: str) -> None:
    """Why the rows written next are changed: the audit_log trigger copies it (R3.2)."""
    await session.execute(text("SELECT set_config('app.reason', :r, true)"), {"r": reason})


async def set_lock_wait(session: AsyncSession, value: str) -> str:
    """How long the next statements of THIS transaction wait for a lock ('2500ms'; '0' = for
    ever). Returns the value to put back."""
    before = (await session.execute(text("SELECT current_setting('lock_timeout')"))).scalar_one()
    await session.execute(text("SELECT set_config('lock_timeout', :v, true)"), {"v": value})
    return str(before)


async def set_job_context(conn: AsyncConnection, tenant_id: UUID) -> None:
    """Context of one background-job transaction for one school (fss_app, RLS applies)."""
    await conn.execute(
        text(
            "SELECT set_config('app.tenant_id', :tenant_id, true),"
            " set_config('app.user_id', :user_id, true), set_config('app.client_ip', '', true)"
        ),
        {"tenant_id": str(tenant_id), "user_id": str(SYSTEM_ACTOR)},
    )


async def set_platform_context(
    session: AsyncSession, actor_id: UUID, tenant_id: UUID | None, client_ip: str
) -> None:
    """Context of one Super Admin transaction (platform service only). The actor stamps
    the audit columns; `tenant_id` is set only while writing one school's rows, because the
    audit_log trigger writes under that school's RLS. fss_platform bypasses RLS itself."""
    await session.execute(
        text(
            "SELECT set_config('app.tenant_id', :tenant_id, true),"
            " set_config('app.user_id', :user_id, true),"
            " set_config('app.client_ip', :client_ip, true)"
        ),
        {
            "tenant_id": str(tenant_id) if tenant_id else "",
            "user_id": str(actor_id),
            "client_ip": client_ip,
        },
    )


def unauthorized() -> HTTPException:
    return HTTPException(
        status_code=401, detail="not authenticated", headers={"WWW-Authenticate": "Bearer"}
    )


async def _authenticate(request: Request, session: AsyncSession, tenant_id: UUID) -> UUID:
    """The user id from a valid access token for THIS school, else 401 (same for all causes)."""
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise unauthorized()
    claims = decode_access_token(token.strip())
    if claims is None or claims.tenant_id != tenant_id:  # a token from school A on school B
        raise unauthorized()
    user = (
        await session.execute(
            text(
                "SELECT status, token_version, must_change_password,"
                " coalesce(temp_password_expires_at <= now(), false) AS expired"
                " FROM users WHERE id = :id"
            ),
            {"id": claims.user_id},
        )
    ).first()  # RLS: only this school's users are visible
    if (
        user is None
        or user.status != "active"
        or user.token_version != claims.version
        or user.expired  # a session opened with a temporary password ends with it
    ):
        raise unauthorized()
    request.state.must_change_password = user.must_change_password
    request.state.token_version = claims.version
    return claims.user_id


@asynccontextmanager
async def tenant_transaction(request: Request, auth: Auth) -> AsyncIterator[TenantDB]:
    """Resolve the school from the host, authenticate, open its transaction."""
    host = request_host(request)
    async with get_sessionmaker(request)() as session, session.begin():
        row = (
            await session.execute(
                text("SELECT tenant_id, status FROM resolve_tenant(:host)"), {"host": host}
            )
        ).first()
        if row is None:
            raise HTTPException(status_code=404, detail="school not found")
        if row.status == "suspended":
            raise HTTPException(status_code=403, detail="school suspended")
        await session.execute(
            text(
                "SELECT set_config('app.tenant_id', :tenant_id, true),"
                " set_config('app.user_id', '', true),"
                " set_config('app.client_ip', :client_ip, true)"
            ),
            {"tenant_id": str(row.tenant_id), "client_ip": client_ip(request)},
        )
        user_id: UUID | None = None
        if auth is not Auth.PUBLIC:
            user_id = await _authenticate(request, session, row.tenant_id)
            if auth is Auth.USER and request.state.must_change_password:
                raise HTTPException(status_code=403, detail="password change required")
            await act_as(session, user_id)
        yield TenantDB(tenant_id=row.tenant_id, user_id=user_id, session=session)


def _tenant_db(auth: Auth) -> Callable[[Request], AsyncIterator[TenantDB]]:
    async def tenant_db(request: Request) -> AsyncIterator[TenantDB]:
        async with tenant_transaction(request, auth) as db:
            yield db

    tenant_db.auth = auth  # type: ignore[attr-defined]  # lets the route-auth test check it
    return tenant_db


tenant_db = _tenant_db(Auth.USER)
public_tenant_db = _tenant_db(Auth.PUBLIC)
password_change_tenant_db = _tenant_db(Auth.USER_MUST_CHANGE_OK)

# scope="function": the transaction commits before the response is sent, so a failed
# commit becomes an error response instead of a silent loss after a 2xx.
CurrentTenantDB = Annotated[TenantDB, Depends(tenant_db, scope="function")]
PublicTenantDB = Annotated[TenantDB, Depends(public_tenant_db, scope="function")]
PasswordChangeTenantDB = Annotated[TenantDB, Depends(password_change_tenant_db, scope="function")]


# Routes that hash a password take NO transaction from a dependency: argon2 must not run while
# a database connection is held (RULES: one school's flood must not stop the others). They
# declare who may call them here and open short transactions with `tenant_transaction`.
def public_without_db() -> None:
    """A public route that opens its own transactions."""


public_without_db.auth = Auth.PUBLIC  # type: ignore[attr-defined]


async def password_change_user(request: Request) -> None:
    """Refuses a bad token before the route's own work, in a transaction closed at once."""
    async with tenant_transaction(request, Auth.USER_MUST_CHANGE_OK):
        pass


password_change_user.auth = Auth.USER_MUST_CHANGE_OK  # type: ignore[attr-defined]
