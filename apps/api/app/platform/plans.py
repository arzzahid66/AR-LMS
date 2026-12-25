"""Plans (module bundles + limits), plan assignment and per-school module overrides (R9.2)."""

import json
from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.platform.common import ERRORS, check_module_keys, not_found, tenant_row
from app.platform.security import CurrentPlatformDB, PlatformDB

router = APIRouter(prefix="/platform/v1", tags=["platform-plans"], responses=ERRORS)

PlanKey = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_-]{1,39}$")]
PlanName = Annotated[str, Field(min_length=1, max_length=100)]


class Plan(BaseModel):
    id: UUID
    key: str
    name: str
    modules: dict[str, dict[str, object]]  # module key -> limits
    limits: dict[str, object]
    is_active: bool


class PlanCreate(BaseModel):
    key: PlanKey
    name: PlanName
    modules: dict[str, dict[str, object]] = {}
    limits: dict[str, object] = {}


class PlanUpdate(BaseModel):
    name: PlanName | None = None
    modules: dict[str, dict[str, object]] | None = None
    limits: dict[str, object] | None = None
    is_active: bool | None = None


class AssignPlan(BaseModel):
    plan_id: UUID


class ModuleOverride(BaseModel):
    enabled: bool
    limits: dict[str, object] | None = None  # left out: keep the current ones; {} removes them


class ModuleState(BaseModel):
    module_key: str
    enabled: bool
    limits: dict[str, object]


async def _plan(db: PlatformDB, plan_id: UUID) -> Plan:
    row = (
        await db.session.execute(
            text("SELECT id, key, name, modules, limits, is_active FROM plans WHERE id = :id"),
            {"id": plan_id},
        )
    ).first()
    if row is None:
        raise not_found("plan")
    return Plan(**row._asdict())


@router.get("/plans", operation_id="listPlans")
async def list_plans(db: CurrentPlatformDB) -> list[Plan]:
    rows = (
        await db.session.execute(
            text("SELECT id, key, name, modules, limits, is_active FROM plans ORDER BY key")
        )
    ).all()
    return [Plan(**r._asdict()) for r in rows]


@router.get("/plans/{plan_id}", operation_id="getPlan")
async def get_plan(plan_id: UUID, db: CurrentPlatformDB) -> Plan:
    return await _plan(db, plan_id)


@router.post("/plans", status_code=201, operation_id="createPlan")
async def create_plan(body: PlanCreate, db: CurrentPlatformDB) -> Plan:
    check_module_keys(body.modules)
    try:
        plan_id: UUID = (
            await db.session.execute(
                text(
                    "INSERT INTO plans (key, name, modules, limits) VALUES"
                    " (:key, :name, CAST(:modules AS jsonb), CAST(:limits AS jsonb)) RETURNING id"
                ),
                {
                    "key": body.key,
                    "name": body.name,
                    "modules": json.dumps(body.modules),
                    "limits": json.dumps(body.limits),
                },
            )
        ).scalar_one()
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="plan key already in use") from exc
    plan = await _plan(db, plan_id)
    await db.audit("plan.create", target=plan.key, after=plan.model_dump(mode="json"))
    return plan


@router.patch("/plans/{plan_id}", operation_id="updatePlan")
async def update_plan(plan_id: UUID, body: PlanUpdate, db: CurrentPlatformDB) -> Plan:
    """Changing a plan does not change schools already on it; re-assign to apply it."""
    before = await _plan(db, plan_id)
    if body.modules is not None:
        check_module_keys(body.modules)
    merged = {**before.model_dump(), **body.model_dump(exclude_none=True)}
    await db.session.execute(
        text(
            "UPDATE plans SET name = :name, modules = CAST(:modules AS jsonb),"
            " limits = CAST(:limits AS jsonb), is_active = :is_active WHERE id = :id"
        ),
        {
            "name": merged["name"],
            "modules": json.dumps(merged["modules"]),
            "limits": json.dumps(merged["limits"]),
            "is_active": merged["is_active"],
            "id": plan_id,
        },
    )
    plan = await _plan(db, plan_id)
    await db.audit(
        "plan.update",
        target=plan.key,
        before=before.model_dump(mode="json"),
        after=plan.model_dump(mode="json"),
    )
    return plan


@router.delete("/plans/{plan_id}", status_code=204, operation_id="deletePlan")
async def delete_plan(plan_id: UUID, db: CurrentPlatformDB) -> Response:
    """Only a plan no school has ever used; otherwise deactivate it."""
    before = await _plan(db, plan_id)
    used = (
        await db.session.execute(
            text("SELECT count(*) FROM subscriptions WHERE plan_id = :id"), {"id": plan_id}
        )
    ).scalar_one()
    if used:
        raise HTTPException(status_code=409, detail="plan is in use: deactivate it instead")
    await db.session.execute(text("DELETE FROM plans WHERE id = :id"), {"id": plan_id})
    await db.audit("plan.delete", target=before.key, before=before.model_dump(mode="json"))
    return Response(status_code=204)


async def apply_plan(db: PlatformDB, tenant_id: UUID, plan_id: UUID) -> str:
    """Make `plan_id` the school's active subscription and switch its modules to the plan:
    plan modules on (with the plan's limits), modules of the previous plan that the new one
    lacks off. Per-school overrides made before are replaced for the plan's modules.
    Returns the plan key. Caller audits."""
    s = db.session
    plan = await _plan(db, plan_id)
    if not plan.is_active:
        raise HTTPException(status_code=409, detail="plan is not active")
    await db.scope(tenant_id)
    previous = (
        await s.execute(
            text(
                "SELECT p.modules FROM subscriptions x JOIN plans p ON p.id = x.plan_id"
                " WHERE x.tenant_id = :t AND x.status = 'active'"
            ),
            {"t": tenant_id},
        )
    ).scalar_one_or_none()
    await s.execute(
        text(
            "UPDATE subscriptions SET status = 'ended', ends_on = current_date"
            " WHERE tenant_id = :t AND status = 'active'"
        ),
        {"t": tenant_id},
    )
    await s.execute(
        text("INSERT INTO subscriptions (tenant_id, plan_id) VALUES (:t, :p)"),
        {"t": tenant_id, "p": plan_id},
    )
    for key in sorted(set((previous or {}).keys()) - set(plan.modules)):
        await s.execute(
            text(
                "UPDATE tenant_modules SET enabled = false WHERE tenant_id = :t AND module_key = :k"
            ),
            {"t": tenant_id, "k": key},
        )
    for key, limits in sorted(plan.modules.items()):
        await _upsert_module(db, tenant_id, key, True, {**plan.limits, **limits})
    return plan.key


async def _upsert_module(
    db: PlatformDB, tenant_id: UUID, key: str, enabled: bool, limits: dict[str, object] | None
) -> None:
    """`limits` None keeps the stored limits (read in the same statement, so none get lost)."""
    await db.session.execute(
        text(
            "INSERT INTO tenant_modules (tenant_id, module_key, enabled, limits, enabled_by,"
            " enabled_at) VALUES (:t, :k, :e,"
            " COALESCE(CAST(:l AS jsonb), '{}'::jsonb), :by, now())"
            " ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = EXCLUDED.enabled,"
            " limits = COALESCE(CAST(:l AS jsonb), tenant_modules.limits),"
            " enabled_by = EXCLUDED.enabled_by,"
            " enabled_at = EXCLUDED.enabled_at"
        ),
        {
            "t": tenant_id,
            "k": key,
            "e": enabled,
            "l": None if limits is None else json.dumps(limits),
            "by": db.admin_id,
        },
    )


@router.put("/schools/{tenant_id}/plan", operation_id="assignSchoolPlan")
async def assign_plan(
    tenant_id: UUID, body: AssignPlan, db: CurrentPlatformDB
) -> list[ModuleState]:
    tenant = await tenant_row(db.session, tenant_id)
    key = await apply_plan(db, tenant_id, body.plan_id)
    await db.audit(
        "school.plan",
        tenant_id=tenant_id,
        target=str(tenant["slug"]),
        after={"plan": key, "starts_on": date.today().isoformat()},
    )
    return await _modules(db, tenant_id)


async def _modules(db: PlatformDB, tenant_id: UUID) -> list[ModuleState]:
    rows = (
        await db.session.execute(
            text(
                "SELECT module_key, enabled, limits FROM tenant_modules WHERE tenant_id = :t"
                " ORDER BY module_key"
            ),
            {"t": tenant_id},
        )
    ).all()
    return [ModuleState(**r._asdict()) for r in rows]


@router.put("/schools/{tenant_id}/modules/{module_key}", operation_id="setSchoolModule")
async def set_school_module(
    tenant_id: UUID, module_key: str, body: ModuleOverride, db: CurrentPlatformDB
) -> list[ModuleState]:
    """Per-school override on top of the plan: switch one module on/off and set its limits.
    Switching without `limits` keeps them."""
    check_module_keys([module_key])
    tenant = await tenant_row(db.session, tenant_id)
    await db.scope(tenant_id)
    before = next((m for m in await _modules(db, tenant_id) if m.module_key == module_key), None)
    await _upsert_module(db, tenant_id, module_key, body.enabled, body.limits)
    modules = await _modules(db, tenant_id)
    after = next(m for m in modules if m.module_key == module_key)
    await db.audit(
        "school.module",
        tenant_id=tenant_id,
        target=f"{tenant['slug']}:{module_key}",
        before=before.model_dump() if before else None,
        after=after.model_dump(),
    )
    return modules
