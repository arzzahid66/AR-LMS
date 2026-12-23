"""Feature flags (RULES R9.4): stage off -> pilot -> general -> retired, pilot schools.

A stage change applies to the school API's next request (no cache); `off` is the kill switch.
"""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.platform.common import ERRORS, not_found, tenant_row
from app.platform.security import CurrentPlatformDB, PlatformDB

router = APIRouter(prefix="/platform/v1/flags", tags=["platform-flags"], responses=ERRORS)

Stage = Literal["off", "pilot", "general", "retired"]


class PilotSchool(BaseModel):
    id: UUID
    slug: str
    name: str


class Flag(BaseModel):
    key: str
    stage: Stage
    description: str
    pilot_schools: list[PilotSchool]


class FlagCreate(BaseModel):
    key: Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]*$", max_length=60)]
    description: Annotated[str, Field(max_length=300)] = ""


class StageChange(BaseModel):
    stage: Stage
    reason: Annotated[str, Field(min_length=3, max_length=500)] | None = None


async def _flag(db: PlatformDB, key: str) -> Flag:
    row = (
        await db.session.execute(
            text("SELECT key, stage, description FROM feature_flags WHERE key = :k"), {"k": key}
        )
    ).first()
    if row is None:
        raise not_found("flag")
    pilots = (
        await db.session.execute(
            text(
                "SELECT t.id, t.slug, t.name FROM feature_flag_tenants f"
                " JOIN tenants t ON t.id = f.tenant_id WHERE f.flag_key = :k ORDER BY t.slug"
            ),
            {"k": key},
        )
    ).all()
    return Flag(**row._asdict(), pilot_schools=[PilotSchool(**p._asdict()) for p in pilots])


@router.get("", operation_id="listFlags")
async def list_flags(db: CurrentPlatformDB) -> list[Flag]:
    keys = (await db.session.execute(text("SELECT key FROM feature_flags ORDER BY key"))).scalars()
    return [await _flag(db, k) for k in list(keys)]


@router.post("", status_code=201, operation_id="createFlag")
async def create_flag(body: FlagCreate, db: CurrentPlatformDB) -> Flag:
    """New flags always start `off` for every school (R9.4)."""
    try:
        await db.session.execute(
            text("INSERT INTO feature_flags (key, stage, description) VALUES (:k, 'off', :d)"),
            {"k": body.key, "d": body.description},
        )
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="flag already exists") from exc
    await db.audit("flag.create", target=body.key, after={"stage": "off"})
    return await _flag(db, body.key)


@router.put("/{key}/stage", operation_id="setFlagStage")
async def set_stage(key: str, body: StageChange, db: CurrentPlatformDB) -> Flag:
    before = await _flag(db, key)
    await db.session.execute(
        text("UPDATE feature_flags SET stage = :st WHERE key = :k"), {"st": body.stage, "k": key}
    )
    await db.audit(
        "flag.stage",
        target=key,
        before={"stage": before.stage},
        after={"stage": body.stage},
        reason=body.reason,
    )
    return await _flag(db, key)


@router.put("/{key}/pilots/{tenant_id}", operation_id="addFlagPilot")
async def add_pilot(key: str, tenant_id: UUID, db: CurrentPlatformDB) -> Flag:
    await _flag(db, key)
    tenant = await tenant_row(db.session, tenant_id)
    await db.scope(tenant_id)  # the audit_log trigger writes under this school's RLS
    await db.session.execute(
        text(
            "INSERT INTO feature_flag_tenants (tenant_id, flag_key) VALUES (:t, :k)"
            " ON CONFLICT DO NOTHING"
        ),
        {"t": tenant_id, "k": key},
    )
    await db.audit(
        "flag.pilot_add", tenant_id=tenant_id, target=f"{key}:{tenant['slug']}", after={"flag": key}
    )
    return await _flag(db, key)


@router.delete("/{key}/pilots/{tenant_id}", operation_id="removeFlagPilot")
async def remove_pilot(key: str, tenant_id: UUID, db: CurrentPlatformDB) -> Flag:
    await _flag(db, key)
    tenant = await tenant_row(db.session, tenant_id)
    await db.scope(tenant_id)
    await db.session.execute(
        text("DELETE FROM feature_flag_tenants WHERE tenant_id = :t AND flag_key = :k"),
        {"t": tenant_id, "k": key},
    )
    await db.audit(
        "flag.pilot_remove",
        tenant_id=tenant_id,
        target=f"{key}:{tenant['slug']}",
        before={"flag": key},
    )
    return await _flag(db, key)
