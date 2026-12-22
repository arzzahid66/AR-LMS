"""Core /api/v1 endpoints: current school (branding + modules) and branches.

Queries never filter by tenant_id themselves: RLS does it from app.tenant_id, which is
the point of this slice (a forgotten WHERE cannot leak another school's rows).
Branch shapes follow the web mocks; /tenant is the trimmed pre-login shape (no status/limits).
"""

from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.flags import enabled_flags
from app.core.tenancy import CurrentTenantDB

router = APIRouter(prefix="/api/v1", tags=["core"])


class PublicTenantOut(BaseModel):
    """Pre-login shell context. Deliberately excludes status, plan limits and ids (T6)."""

    name: str
    short_name: str
    logo_url: str | None
    primary_color: str | None
    primary_foreground_color: str | None
    show_powered_by: bool
    modules: list[str]  # enabled module keys only
    feature_flags: list[str]  # flag keys on for this school (no stages, no pilot lists)


class BranchOut(BaseModel):
    id: UUID
    tenant_id: UUID
    name: str
    address: str | None
    is_main: bool


class BranchIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    address: str | None = Field(default=None, max_length=500)


@router.get("/tenant")
async def get_tenant(db: CurrentTenantDB) -> PublicTenantOut:
    """Public school context for the web shell (pre-login): branding, enabled module keys
    and enabled feature-flag keys."""
    s = db.session
    row = (
        await s.execute(
            text(
                "SELECT t.name, coalesce(b.short_name, t.name) AS short_name,"
                " b.logo_key AS logo_url, b.primary_color, b.primary_foreground_color,"
                " coalesce(b.show_powered_by, true) AS show_powered_by"
                " FROM tenants t LEFT JOIN tenant_branding b ON b.tenant_id = t.id"
            )
        )
    ).one()
    modules = (
        await s.execute(
            text("SELECT module_key FROM tenant_modules WHERE enabled ORDER BY module_key")
        )
    ).scalars()
    return PublicTenantOut(
        **row._asdict(), modules=list(modules), feature_flags=await enabled_flags(s)
    )


@router.get("/branches")
async def list_branches(db: CurrentTenantDB) -> list[BranchOut]:
    rows = (
        await db.session.execute(
            text(
                "SELECT id, tenant_id, name, address, is_main FROM branches"
                " ORDER BY is_main DESC, name, id"
            )
        )
    ).all()
    return [BranchOut.model_validate(r._asdict()) for r in rows]


@router.post("/branches", status_code=201)
async def create_branch(body: BranchIn, db: CurrentTenantDB) -> BranchOut:
    # No permission model until M1; writes need an acting user (dev user in dev mode).
    if db.user_id is None:
        raise HTTPException(status_code=401, detail="authentication required")
    row = (
        await db.session.execute(
            text(
                "INSERT INTO branches (name, address) VALUES (:name, :address)"
                " RETURNING id, tenant_id, name, address, is_main"
            ),
            {"name": body.name, "address": body.address},
        )
    ).one()
    return BranchOut.model_validate(row._asdict())
