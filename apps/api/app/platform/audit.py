"""Read the platform audit log (append-only; written by every platform write)."""

from datetime import datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel
from sqlalchemy import text

from app.platform.common import ERRORS
from app.platform.security import CurrentPlatformDB

router = APIRouter(prefix="/platform/v1/audit", tags=["platform-audit"], responses=ERRORS)


class AuditEntry(BaseModel):
    id: UUID
    at: datetime
    actor_id: UUID
    actor_email: str
    action: str
    target_tenant_id: UUID | None
    target: str | None
    before: dict[str, Any] | None
    after: dict[str, Any] | None
    reason: str | None
    ip: str | None


class AuditPage(BaseModel):
    items: list[AuditEntry]
    total: int


@router.get("", operation_id="listPlatformAudit")
async def list_audit(
    db: CurrentPlatformDB,
    tenant_id: UUID | None = None,
    action: Annotated[str | None, Query(max_length=60)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AuditPage:
    params = {"tenant": tenant_id, "action": action}
    total = (
        await db.session.execute(
            text(
                "SELECT count(*) FROM platform_audit_log"
                " WHERE (CAST(:tenant AS uuid) IS NULL OR target_tenant_id = :tenant)"
                " AND (CAST(:action AS text) IS NULL OR action = :action)"
            ),
            params,
        )
    ).scalar_one()
    rows = (
        await db.session.execute(
            text(
                "SELECT id, at, actor_id, actor_email, action, target_tenant_id, target, before,"
                " after, reason, host(ip) AS ip FROM platform_audit_log"
                " WHERE (CAST(:tenant AS uuid) IS NULL OR target_tenant_id = :tenant)"
                " AND (CAST(:action AS text) IS NULL OR action = :action)"
                " ORDER BY at DESC, id DESC LIMIT :limit OFFSET :offset"
            ),
            {**params, "limit": limit, "offset": offset},
        )
    ).all()
    return AuditPage(items=[AuditEntry(**r._asdict()) for r in rows], total=total)
