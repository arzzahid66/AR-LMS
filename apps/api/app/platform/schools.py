"""Schools: list/search, detail, onboarding, branding, suspend/reactivate (RULES R9.1-9.3)."""

import re
import secrets
from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.config import FEE_CHECK_STALE_HOURS
from app.core.modules import students_cap
from app.core.passwords import hash_password_async, password_problem
from app.core.rbac import grant_role, seed_system_roles
from app.platform.common import (
    ERRORS,
    RESERVED_NAMES,
    Color,
    Host,
    LogoPath,
    Slug,
    not_found,
    tenant_row,
)
from app.platform.config import get_platform_settings
from app.platform.plans import apply_plan
from app.platform.security import CurrentPlatformDB, PlatformDB

router = APIRouter(prefix="/platform/v1/schools", tags=["platform-schools"], responses=ERRORS)

SchoolStatus = Literal["trial", "active", "suspended"]
USERNAME_RE = re.compile(r"^[A-Za-z0-9._@-]{1,64}$")


class FeeCheckSummary(BaseModel):
    """The nightly fee integrity check, counts only: no student or payment data (R9)."""

    status: Literal["never", "ok", "mismatch", "failed"]  # of the latest run
    last_checked_at: datetime | None  # latest completed (ok / mismatch) run
    stale: bool  # none completed in the last 48 hours
    mismatch_count: int  # these three: of that completed run
    challans_checked: int
    payments_checked: int


class SchoolSummary(BaseModel):
    id: UUID
    slug: str
    name: str
    status: SchoolStatus
    primary_host: str | None
    created_at: datetime
    branches_count: int
    users_count: int
    last_login_at: datetime | None  # latest login of any user of the school
    fee_check: FeeCheckSummary | None  # null: the fees module is off
    students_count: int  # active students, all branches
    students_cap: int | None  # the limit in force; null: none
    over_cap: bool  # more than the cap (the school is told already at the cap)


class SchoolList(BaseModel):
    items: list[SchoolSummary]
    total: int


class Branding(BaseModel):
    short_name: str
    logo_url: str | None
    primary_color: str
    primary_foreground_color: str
    show_powered_by: bool


class SchoolModule(BaseModel):
    module_key: str
    enabled: bool
    limits: dict[str, object]


class SchoolSubscription(BaseModel):
    plan_id: UUID
    plan_key: str
    plan_name: str
    status: str
    starts_on: date


class SchoolDetail(SchoolSummary):
    timezone: str
    domains: list[str]
    branding: Branding | None
    modules: list[SchoolModule]
    subscription: SchoolSubscription | None


class SchoolCreate(BaseModel):
    slug: Slug
    name: Annotated[str, Field(min_length=1, max_length=200)]
    host: Host | None = None  # default: <slug>.<school_base_domain>
    status: Literal["trial", "active"] = "trial"
    short_name: Annotated[str, Field(min_length=1, max_length=60)] | None = None
    primary_color: Color = "#1d4ed8"
    primary_foreground_color: Color = "#ffffff"
    plan_id: UUID | None = None
    admin_username: Annotated[str, Field(pattern=USERNAME_RE.pattern)] = "admin"
    admin_email: Annotated[str, Field(max_length=254)] | None = None


class SchoolCreated(BaseModel):
    school: SchoolDetail
    admin_username: str
    temporary_password: str  # shown once; the admin must change it at first login


class BrandingUpdate(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=200)] | None = None
    short_name: Annotated[str, Field(min_length=1, max_length=60)] | None = None
    logo_url: LogoPath | None = None
    clear_logo: bool = False
    primary_color: Color | None = None
    primary_foreground_color: Color | None = None
    show_powered_by: bool | None = None


class Reason(BaseModel):
    reason: Annotated[str, Field(min_length=3, max_length=500)]


# One statement for the list and the detail (id NULL = all schools); no string building.
_SUMMARY_SQL = (
    "SELECT t.id, t.slug, t.name, t.status, t.created_at, t.timezone,"
    " (SELECT d.host FROM tenant_domains d WHERE d.tenant_id = t.id AND d.is_primary"
    "  ORDER BY d.host LIMIT 1) AS primary_host,"
    " (SELECT count(*) FROM branches b WHERE b.tenant_id = t.id) AS branches_count,"
    " (SELECT count(*) FROM users u WHERE u.tenant_id = t.id) AS users_count,"
    " (SELECT max(u.last_login_at) FROM users u WHERE u.tenant_id = t.id) AS last_login_at,"
    " (SELECT count(*) FROM students st WHERE st.tenant_id = t.id AND st.status = 'active')"
    "  AS students_count,"
    " (SELECT m.limits -> 'students_cap' FROM tenant_modules m"
    "  WHERE m.tenant_id = t.id AND m.module_key = 'students') AS students_cap"
    " FROM tenants t"
    " WHERE (CAST(:id AS uuid) IS NULL OR t.id = :id)"
    " AND (CAST(:pat AS text) IS NULL OR t.name ILIKE :pat OR t.slug ILIKE :pat)"
    " AND (CAST(:status AS text) IS NULL OR t.status = :status)"
    " ORDER BY t.created_at DESC, t.id LIMIT :limit OFFSET :offset"
)
_COUNT_SQL = (
    "SELECT count(*) FROM tenants t"
    " WHERE (CAST(:pat AS text) IS NULL OR t.name ILIKE :pat OR t.slug ILIKE :pat)"
    " AND (CAST(:status AS text) IS NULL OR t.status = :status)"
)
_NO_FILTER = {"pat": None, "status": None, "limit": 1, "offset": 0}


# fss_platform may read only these columns of the runs (migration 0015), never the findings.
_FEE_CHECKS_SQL = (
    "SELECT m.tenant_id, coalesce(l.status, 'never') AS status,"
    " d.finished_at AS last_checked_at,"
    " coalesce(d.finished_at < now() - make_interval(hours => :hours), true) AS stale,"
    " coalesce(d.mismatch_count, 0) AS mismatch_count,"
    " coalesce(d.challans_checked, 0) AS challans_checked,"
    " coalesce(d.payments_checked, 0) AS payments_checked"
    " FROM tenant_modules m"
    " LEFT JOIN LATERAL (SELECT r.status FROM fee_integrity_runs r"
    "   WHERE r.tenant_id = m.tenant_id ORDER BY r.started_at DESC LIMIT 1) l ON true"
    " LEFT JOIN LATERAL (SELECT r.finished_at, r.mismatch_count, r.challans_checked,"
    "   r.payments_checked FROM fee_integrity_runs r"
    "   WHERE r.tenant_id = m.tenant_id AND r.status <> 'failed'"
    "   ORDER BY r.started_at DESC LIMIT 1) d ON true"
    " WHERE m.module_key = 'fees' AND m.enabled AND m.tenant_id = ANY(:ids)"
)


async def _fee_checks(db: PlatformDB, ids: list[UUID]) -> dict[UUID, FeeCheckSummary]:
    rows = await db.session.execute(
        text(_FEE_CHECKS_SQL), {"ids": ids, "hours": FEE_CHECK_STALE_HOURS}
    )
    return {r.tenant_id: FeeCheckSummary.model_validate(r, from_attributes=True) for r in rows}


def _summary(row: Any) -> dict[str, Any]:
    data: dict[str, Any] = row._asdict()
    cap = students_cap(data["students_cap"])
    data.update(students_cap=cap, over_cap=cap is not None and data["students_count"] > cap)
    return data


async def school_detail(db: PlatformDB, tenant_id: UUID) -> SchoolDetail:
    s = db.session
    row = (await s.execute(text(_SUMMARY_SQL), {**_NO_FILTER, "id": tenant_id})).first()
    if row is None:
        raise not_found("school")
    domains = (
        await s.execute(
            text(
                "SELECT host FROM tenant_domains WHERE tenant_id = :id"
                " ORDER BY is_primary DESC, host"
            ),
            {"id": tenant_id},
        )
    ).scalars()
    brand = (
        await s.execute(
            text(
                "SELECT short_name, logo_key AS logo_url, primary_color, primary_foreground_color,"
                " show_powered_by FROM tenant_branding WHERE tenant_id = :id"
            ),
            {"id": tenant_id},
        )
    ).first()
    modules = (
        await s.execute(
            text(
                "SELECT module_key, enabled, limits FROM tenant_modules"
                " WHERE tenant_id = :id ORDER BY module_key"
            ),
            {"id": tenant_id},
        )
    ).all()
    sub = (
        await s.execute(
            text(
                "SELECT p.id AS plan_id, p.key AS plan_key, p.name AS plan_name, x.status,"
                " x.starts_on FROM subscriptions x JOIN plans p ON p.id = x.plan_id"
                " WHERE x.tenant_id = :id AND x.status = 'active'"
            ),
            {"id": tenant_id},
        )
    ).first()
    return SchoolDetail(
        **_summary(row),
        fee_check=(await _fee_checks(db, [tenant_id])).get(tenant_id),
        domains=list(domains),
        branding=Branding(**brand._asdict()) if brand else None,
        modules=[SchoolModule(**m._asdict()) for m in modules],
        subscription=SchoolSubscription(**sub._asdict()) if sub else None,
    )


@router.get("", operation_id="listSchools")
async def list_schools(
    db: CurrentPlatformDB,
    q: Annotated[str | None, Query(max_length=100)] = None,
    status: SchoolStatus | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> SchoolList:
    pattern = None
    if q and q.strip():
        escaped = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
    params = {"pat": pattern, "status": status}
    total = (await db.session.execute(text(_COUNT_SQL), params)).scalar_one()
    rows = (
        await db.session.execute(
            text(_SUMMARY_SQL), {**params, "id": None, "limit": limit, "offset": offset}
        )
    ).all()
    checks = await _fee_checks(db, [r.id for r in rows])
    items = [SchoolSummary(**_summary(r), fee_check=checks.get(r.id)) for r in rows]
    return SchoolList(items=items, total=total)


@router.get("/{tenant_id}", operation_id="getSchool")
async def get_school(tenant_id: UUID, db: CurrentPlatformDB) -> SchoolDetail:
    return await school_detail(db, tenant_id)


def _session_window(today: date) -> tuple[str, date, date]:
    """Pakistani school year: 1 April to 31 March."""
    start_year = today.year if today.month >= 4 else today.year - 1
    return (
        f"{start_year}-{str(start_year + 1)[2:]}",
        date(start_year, 4, 1),
        date(start_year + 1, 3, 31),
    )


@router.post("", status_code=201, operation_id="createSchool")
async def create_school(
    body: SchoolCreate, db: CurrentPlatformDB, response: Response
) -> SchoolCreated:
    """Onboard a school in one transaction: school, primary host, branding, Main Campus,
    system roles, current academic session, first admin (temporary password, must change)
    and, optionally, a plan with its modules. The temporary password is returned once."""
    s = db.session
    host = body.host or f"{body.slug}.{get_platform_settings().school_base_domain}"
    own_host = get_platform_settings().platform_host.strip().lower()
    if (
        body.slug in RESERVED_NAMES
        or host.split(".")[0] in RESERVED_NAMES
        or (own_host and host == own_host)
    ):
        raise HTTPException(status_code=422, detail="slug or host is reserved")
    taken = (
        await s.execute(
            text(
                "SELECT (SELECT count(*) FROM tenants WHERE slug = :slug) AS slugs,"
                " (SELECT count(*) FROM tenant_domains WHERE host = :host) AS hosts"
            ),
            {"slug": body.slug, "host": host},
        )
    ).one()
    if taken.slugs:
        raise HTTPException(status_code=409, detail="slug already in use")
    if taken.hosts:
        raise HTTPException(status_code=409, detail="host already in use")
    tid: UUID = (await s.execute(text("SELECT uuidv7()"))).scalar_one()
    temp_password = secrets.token_urlsafe(12)
    if password_problem(temp_password, body.admin_username):
        temp_password = secrets.token_urlsafe(16)
    password_hash = await hash_password_async(temp_password)
    await db.scope(tid)
    try:
        await s.execute(
            text("INSERT INTO tenants (id, slug, name, status) VALUES (:id, :slug, :name, :st)"),
            {"id": tid, "slug": body.slug, "name": body.name, "st": body.status},
        )
        await s.execute(
            text("INSERT INTO tenant_domains (tenant_id, host, is_primary) VALUES (:t, :h, true)"),
            {"t": tid, "h": host},
        )
        await s.execute(
            text(
                "INSERT INTO tenant_branding (tenant_id, short_name, primary_color,"
                " primary_foreground_color) VALUES (:t, :n, :c, :f)"
            ),
            {
                "t": tid,
                "n": body.short_name or body.name[:60],
                "c": body.primary_color,
                "f": body.primary_foreground_color,
            },
        )
        await s.execute(
            text(
                "INSERT INTO branches (tenant_id, name, is_main) VALUES (:t, 'Main Campus', true)"
            ),
            {"t": tid},
        )
        await seed_system_roles(s)
        name, starts, ends = _session_window(date.today())
        await s.execute(
            text(
                "INSERT INTO academic_sessions (tenant_id, name, starts_on, ends_on, is_current)"
                " VALUES (:t, :n, :s, :e, true)"
            ),
            {"t": tid, "n": name, "s": starts, "e": ends},
        )
        admin_id: UUID = (
            await s.execute(
                text(
                    "INSERT INTO users (tenant_id, username, email, password_hash,"
                    " must_change_password) VALUES (:t, :u, :e, :h, true) RETURNING id"
                ),
                {"t": tid, "u": body.admin_username, "e": body.admin_email, "h": password_hash},
            )
        ).scalar_one()
        await grant_role(s, admin_id, "admin")
        plan_key: str | None = None
        if body.plan_id is not None:
            plan_key = await apply_plan(db, tid, body.plan_id)
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="slug or host already in use") from exc
    await db.audit(
        "school.create",
        tenant_id=tid,
        target=body.slug,
        after={
            "slug": body.slug,
            "name": body.name,
            "status": body.status,
            "host": host,
            "plan": plan_key,
            "admin_username": body.admin_username,
        },
    )
    response.headers["Cache-Control"] = "no-store"
    return SchoolCreated(
        school=await school_detail(db, tid),
        admin_username=body.admin_username,
        temporary_password=temp_password,
    )


@router.patch("/{tenant_id}/branding", operation_id="updateSchoolBranding")
async def update_branding(
    tenant_id: UUID, body: BrandingUpdate, db: CurrentPlatformDB
) -> SchoolDetail:
    tenant = await tenant_row(db.session, tenant_id)
    await db.scope(tenant_id)
    before = (
        await db.session.execute(
            text(
                "SELECT short_name, logo_key, primary_color, primary_foreground_color,"
                " show_powered_by FROM tenant_branding WHERE tenant_id = :t"
            ),
            {"t": tenant_id},
        )
    ).first()
    if before is None:
        raise not_found("branding")
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if body.logo_url is not None and body.clear_logo:
        raise HTTPException(status_code=422, detail="logo_url and clear_logo are exclusive")
    merged = {
        "short_name": changes.get("short_name", before.short_name),
        "logo_key": None if body.clear_logo else changes.get("logo_url", before.logo_key),
        "primary_color": changes.get("primary_color", before.primary_color),
        "primary_foreground_color": changes.get(
            "primary_foreground_color", before.primary_foreground_color
        ),
        "show_powered_by": changes.get("show_powered_by", before.show_powered_by),
    }
    await db.session.execute(
        text(
            "UPDATE tenant_branding SET short_name = :short_name, logo_key = :logo_key,"
            " primary_color = :primary_color,"
            " primary_foreground_color = :primary_foreground_color,"
            " show_powered_by = :show_powered_by WHERE tenant_id = :t"
        ),
        {**merged, "t": tenant_id},
    )
    new_name = changes.get("name")
    if new_name is not None:
        await db.session.execute(
            text("UPDATE tenants SET name = :n WHERE id = :t"), {"n": new_name, "t": tenant_id}
        )
    await db.audit(
        "school.branding",
        tenant_id=tenant_id,
        target=str(tenant["slug"]),
        before={**before._asdict(), "name": tenant["name"]},
        after={**merged, "name": new_name or tenant["name"]},
    )
    return await school_detail(db, tenant_id)


async def _set_status(
    db: PlatformDB, tenant_id: UUID, new: str, allowed_from: set[str], action: str, reason: str
) -> SchoolDetail:
    tenant = await tenant_row(db.session, tenant_id)
    if tenant["status"] not in allowed_from:
        raise HTTPException(status_code=409, detail=f"school is {tenant['status']}")
    await db.scope(tenant_id)
    await db.session.execute(
        text("UPDATE tenants SET status = :st WHERE id = :t"), {"st": new, "t": tenant_id}
    )
    await db.audit(
        action,
        tenant_id=tenant_id,
        target=str(tenant["slug"]),
        before={"status": tenant["status"]},
        after={"status": new},
        reason=reason,
    )
    return await school_detail(db, tenant_id)


@router.post("/{tenant_id}/suspend", operation_id="suspendSchool")
async def suspend_school(tenant_id: UUID, body: Reason, db: CurrentPlatformDB) -> SchoolDetail:
    """Logins, refresh and every existing access token of the school stop working at once
    (the school API refuses a suspended school's host). Data is kept."""
    return await _set_status(
        db, tenant_id, "suspended", {"trial", "active"}, "school.suspend", body.reason
    )


@router.post("/{tenant_id}/reactivate", operation_id="reactivateSchool")
async def reactivate_school(tenant_id: UUID, body: Reason, db: CurrentPlatformDB) -> SchoolDetail:
    return await _set_status(
        db, tenant_id, "active", {"suspended"}, "school.reactivate", body.reason
    )
