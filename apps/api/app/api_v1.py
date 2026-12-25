"""Core /api/v1 endpoints: current school (branding + modules), branches, academic sessions.

Queries never filter by tenant_id themselves: RLS does it from app.tenant_id, which is
the point of this slice (a forgotten WHERE cannot leak another school's rows).
Branch shapes follow the web mocks; /tenant is the trimmed pre-login shape (no status/limits).
"""

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.academic import MAX_SESSION_MONTHS, session_too_long
from app.core.flags import enabled_flags
from app.core.locks import SHORT_LOCK_WAIT
from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED, ApiError
from app.core.tenancy import CurrentTenantDB, PublicTenantDB
from app.modules import REGISTRY

router = APIRouter(prefix="/api/v1", tags=["core"], responses=TENANT_ERRORS)

# Only modules the code can serve are announced to the shell (QA Q1): a stray or mistyped
# tenant_modules row must not show a menu item whose API is 404.
REGISTERED_MODULE_KEYS = sorted(m.key for m in REGISTRY)


class PublicTenant(BaseModel):
    """Pre-login shell context. Deliberately excludes status, plan limits and ids (T6)."""

    name: str
    short_name: str
    logo_url: str | None
    primary_color: str | None
    primary_foreground_color: str | None
    show_powered_by: bool
    modules: list[str]  # enabled module keys that exist in the code registry
    feature_flags: list[str]  # flag keys on for this school (no stages, no pilot lists)


class Branch(BaseModel):
    id: UUID
    tenant_id: UUID
    name: str
    address: str | None
    is_main: bool
    is_active: bool


class BranchCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    address: str | None = Field(default=None, max_length=500)


@router.get("/tenant", operation_id="getTenant")
async def get_tenant(db: PublicTenantDB) -> PublicTenant:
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
            text(
                "SELECT module_key FROM tenant_modules"
                " WHERE enabled AND module_key = ANY(:keys) ORDER BY module_key"
            ),
            {"keys": REGISTERED_MODULE_KEYS},
        )
    ).scalars()
    return PublicTenant(
        **row._asdict(), modules=list(modules), feature_flags=await enabled_flags(s)
    )


DENIED: dict[int | str, dict[str, object]] = {
    **UNAUTHORIZED,
    403: {"model": ApiError, "description": "Permission denied"},
    404: {"model": ApiError, "description": "Not found (also when outside your branches)"},
}


class BranchUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    address: str | None = Field(default=None, max_length=500)
    is_active: bool | None = None


async def _branch(db: CurrentTenantDB, access: Access, branch_id: UUID, key: str) -> Branch:
    """One branch, or 404 when it doesn't exist or is outside the user's branches."""
    if not branch_in_scope(access, key, branch_id):
        raise not_found("branch")
    row = (
        await db.session.execute(
            text(
                "SELECT id, tenant_id, name, address, is_main, is_active"
                " FROM branches WHERE id = :id"
            ),
            {"id": branch_id},
        )
    ).first()
    if row is None:
        raise not_found("branch")
    return Branch.model_validate(row._asdict())


@router.get("/branches", operation_id="listBranches", responses=DENIED)
async def list_branches(
    db: CurrentTenantDB, access: Annotated[Access, guard("branches.view")]
) -> list[Branch]:
    allowed = access.allowed_branch_ids("branches.view")  # None = all branches
    rows = (
        await db.session.execute(
            text(
                "SELECT id, tenant_id, name, address, is_main, is_active FROM branches"
                " WHERE (CAST(:all AS boolean) OR id = ANY(:ids))"
                " ORDER BY is_main DESC, name, id"
            ),
            {"all": allowed is None, "ids": sorted(allowed or [])},
        )
    ).all()
    return [Branch.model_validate(r._asdict()) for r in rows]


@router.get("/branches/{branch_id}", operation_id="getBranch", responses=DENIED)
async def get_branch(
    branch_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard("branches.view")]
) -> Branch:
    return await _branch(db, access, branch_id, "branches.view")


@router.post("/branches", status_code=201, operation_id="createBranch", responses=DENIED)
async def create_branch(
    body: BranchCreate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("branches.manage", school_wide=True)],
) -> Branch:
    row = (
        await db.session.execute(
            text(
                "INSERT INTO branches (name, address) VALUES (:name, :address)"
                " RETURNING id, tenant_id, name, address, is_main, is_active"
            ),
            {"name": body.name, "address": body.address},
        )
    ).one()
    return Branch.model_validate(row._asdict())


@router.patch("/branches/{branch_id}", operation_id="updateBranch", responses=DENIED)
async def update_branch(
    branch_id: UUID,
    body: BranchUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard("branches.manage")],
) -> Branch:
    """Branches are never deleted (data points at them): deactivate instead. The main
    campus can't be deactivated."""
    current = await _branch(db, access, branch_id, "branches.manage")
    if body.is_active is not None and access.allowed_branch_ids("branches.manage") is not None:
        raise HTTPException(
            status_code=403, detail="only an all-branches manager can (de)activate a branch"
        )
    if body.is_active is False and current.is_main:
        raise HTTPException(status_code=409, detail="the main branch cannot be deactivated")
    fields = body.model_dump(exclude_unset=True)
    if fields.get("name") is None:
        fields.pop("name", None)
    if fields.get("is_active") is None:
        fields.pop("is_active", None)
    merged = {**current.model_dump(), **fields}
    row = (
        await db.session.execute(
            text(
                "UPDATE branches SET name = :name, address = :address, is_active = :is_active"
                " WHERE id = :id RETURNING id, tenant_id, name, address, is_main, is_active"
            ),
            {**{k: merged[k] for k in ("name", "address", "is_active")}, "id": branch_id},
        )
    ).one()
    return Branch.model_validate(row._asdict())


# ---- Academic sessions (school-wide) ----


class AcademicSession(BaseModel):
    id: UUID
    name: str
    starts_on: date
    ends_on: date
    is_current: bool


class AcademicSessionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    starts_on: date
    ends_on: date
    is_current: bool = False


class AcademicSessionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    starts_on: date | None = None
    ends_on: date | None = None


def _check_dates(starts_on: date, ends_on: date) -> None:
    if ends_on <= starts_on:
        raise HTTPException(status_code=422, detail="ends_on must be after starts_on")
    if session_too_long(starts_on, ends_on):
        detail = f"a session cannot be longer than {MAX_SESSION_MONTHS} months"
        raise HTTPException(status_code=422, detail=detail)


async def _unset_current(db: CurrentTenantDB) -> None:
    await db.session.execute(
        text("UPDATE academic_sessions SET is_current = false WHERE is_current")
    )


async def _session(db: CurrentTenantDB, session_id: UUID) -> AcademicSession:
    row = (
        await db.session.execute(
            text(
                "SELECT id, name, starts_on, ends_on, is_current"
                " FROM academic_sessions WHERE id = :id"
            ),
            {"id": session_id},
        )
    ).first()
    if row is None:
        raise not_found("academic session")
    return AcademicSession.model_validate(row._asdict())


@router.get("/academic-sessions", operation_id="listAcademicSessions", responses=DENIED)
async def list_sessions(
    db: CurrentTenantDB, _: Annotated[Access, guard("sessions.view")]
) -> list[AcademicSession]:
    rows = (
        await db.session.execute(
            text(
                "SELECT id, name, starts_on, ends_on, is_current FROM academic_sessions"
                " ORDER BY starts_on DESC, id"
            )
        )
    ).all()
    return [AcademicSession.model_validate(r._asdict()) for r in rows]


@router.post(
    "/academic-sessions", status_code=201, operation_id="createAcademicSession", responses=DENIED
)
async def create_session(
    body: AcademicSessionCreate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("sessions.manage")],
) -> AcademicSession:
    _check_dates(body.starts_on, body.ends_on)
    if body.is_current:
        await _unset_current(db)
    row = (
        await db.session.execute(
            text(
                "INSERT INTO academic_sessions (name, starts_on, ends_on, is_current)"
                " VALUES (:name, :s, :e, :cur) ON CONFLICT DO NOTHING"
                " RETURNING id, name, starts_on, ends_on, is_current"
            ),
            {"name": body.name, "s": body.starts_on, "e": body.ends_on, "cur": body.is_current},
        )
    ).first()
    if row is None:
        raise HTTPException(status_code=409, detail="a session with this name already exists")
    return AcademicSession.model_validate(row._asdict())


@router.patch(
    "/academic-sessions/{session_id}",
    operation_id="updateAcademicSession",
    dependencies=[SHORT_LOCK_WAIT],
    responses=DENIED,
)
async def update_session(
    session_id: UUID,
    body: AcademicSessionUpdate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("sessions.manage")],
) -> AcademicSession:
    current = await _session(db, session_id)
    merged = {**current.model_dump(), **body.model_dump(exclude_none=True)}
    _check_dates(merged["starts_on"], merged["ends_on"])
    clash = (
        await db.session.execute(
            text("SELECT 1 FROM academic_sessions WHERE name = :n AND id <> :id"),
            {"n": merged["name"], "id": session_id},
        )
    ).first()
    if clash:
        raise HTTPException(status_code=409, detail="a session with this name already exists")
    await db.session.execute(
        text(
            "UPDATE academic_sessions SET name = :name, starts_on = :starts_on,"
            " ends_on = :ends_on WHERE id = :id"
        ),
        {**{k: merged[k] for k in ("name", "starts_on", "ends_on")}, "id": session_id},
    )
    return await _session(db, session_id)


@router.post(
    "/academic-sessions/{session_id}/set-current",
    operation_id="setCurrentAcademicSession",
    responses=DENIED,
)
async def set_current_session(
    session_id: UUID, db: CurrentTenantDB, _: Annotated[Access, guard("sessions.manage")]
) -> AcademicSession:
    await _session(db, session_id)
    await _unset_current(db)
    await db.session.execute(
        text("UPDATE academic_sessions SET is_current = true WHERE id = :id"), {"id": session_id}
    )
    return await _session(db, session_id)
