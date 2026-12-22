"""Tenant resolution and the per-request tenant transaction.

RULES R1.3, docs/DB-ARCHITECTURE.md §2.

Every school-data request runs inside ONE transaction that starts with
`set_config('app.tenant_id' | 'app.user_id' | 'app.client_ip', value, true)`. The `true`
makes them transaction-local (SET LOCAL), so with PgBouncer in transaction mode nothing
carries over to the next request on the same server connection. Never use session-level SET.
"""

import ipaddress
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import get_sessionmaker

DEV_TENANT_HEADER = "x-tenant"


@dataclass(frozen=True)
class TenantDB:
    tenant_id: UUID
    user_id: UUID | None  # None until auth (M1), except the dev user in dev mode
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


def _client_ip(request: Request) -> str:
    """Peer address for audit_log.ip ('' if not an IP). Proxy headers are not trusted yet."""
    host = request.client.host if request.client else ""
    try:
        return str(ipaddress.ip_address(host))
    except ValueError:
        return ""


async def tenant_db(request: Request) -> AsyncIterator[TenantDB]:
    """Resolve the school from the host and open its transaction (commit on success)."""
    settings = get_settings()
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
        # Until auth (M1) there is no user: writes are rejected by the audit trigger unless
        # dev mode supplies the fixed dev user.
        user_id = settings.dev_user_id if settings.dev_mode else None
        client_ip = _client_ip(request)
        await session.execute(
            text(
                "SELECT set_config('app.tenant_id', :tenant_id, true),"
                " set_config('app.user_id', :user_id, true),"
                " set_config('app.client_ip', :client_ip, true)"
            ),
            {
                "tenant_id": str(row.tenant_id),
                "user_id": str(user_id or ""),
                "client_ip": client_ip,
            },
        )
        yield TenantDB(tenant_id=row.tenant_id, user_id=user_id, session=session)


# scope="function": the transaction commits before the response is sent, so a failed
# commit becomes an error response instead of a silent loss after a 2xx.
CurrentTenantDB = Annotated[TenantDB, Depends(tenant_db, scope="function")]
