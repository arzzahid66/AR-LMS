"""Fee heads (school-wide) and the class fees of the current session (branch-scoped).

Neither touches issued challans: challan items copy the name and amount when issued.
Nothing is deleted; a head is switched off, and a class amount of 0 means "not charged".
"""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.fees.common import (
    ERRORS,
    MANAGE,
    VIEW,
    NoNul,
    Paisa,
    conflict,
    current_session,
    scope_ids,
)

router = APIRouter(tags=["fees"], responses=ERRORS)

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100), NoNul]
Kind = Literal["primary", "additional"]
Frequency = Literal["monthly", "quarterly", "annual", "one_time"]


class FeeHeadCreate(BaseModel):
    name: Name
    kind: Kind = "primary"
    frequency: Frequency = "monthly"


class FeeHeadUpdate(BaseModel):
    name: Name | None = None
    kind: Kind | None = None
    frequency: Frequency | None = None
    is_active: bool | None = None


class FeeHead(BaseModel):
    id: UUID
    name: str
    kind: Kind
    frequency: Frequency
    is_active: bool


class ClassFeeItem(BaseModel):
    fee_head_id: UUID
    amount_minor: Paisa


class ClassFeesSave(BaseModel):
    items: list[ClassFeeItem] = Field(max_length=100)


class ClassFees(BaseModel):
    class_id: UUID
    class_name: str
    branch_id: UUID
    editable: bool
    items: list[ClassFeeItem]  # heads with an amount above 0


@router.get("/heads", operation_id="listFeeHeads")
async def list_fee_heads(db: CurrentTenantDB, _: Annotated[Access, guard(VIEW)]) -> list[FeeHead]:
    rows = await db.session.execute(
        text("SELECT id, name, kind, frequency, is_active FROM fee_heads ORDER BY lower(name)")
    )
    return [FeeHead(**r._asdict()) for r in rows]


@router.post("/heads", status_code=201, operation_id="createFeeHead")
async def create_fee_head(
    body: FeeHeadCreate, db: CurrentTenantDB, _: Annotated[Access, guard(MANAGE, school_wide=True)]
) -> FeeHead:
    try:
        row = (
            await db.session.execute(
                text(
                    "INSERT INTO fee_heads (name, kind, frequency) VALUES (:name, :kind,"
                    " :frequency) RETURNING id, name, kind, frequency, is_active"
                ),
                body.model_dump(),
            )
        ).one()
    except IntegrityError as exc:
        raise conflict("a fee head with this name already exists") from exc
    return FeeHead(**row._asdict())


@router.patch("/heads/{head_id}", operation_id="updateFeeHead")
async def update_fee_head(
    head_id: UUID,
    body: FeeHeadUpdate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard(MANAGE, school_wide=True)],
) -> FeeHead:
    try:
        row = (
            await db.session.execute(
                text(
                    "UPDATE fee_heads SET name = coalesce(:name, name),"
                    " kind = coalesce(:kind, kind), frequency = coalesce(:frequency, frequency),"
                    " is_active = coalesce(:is_active, is_active) WHERE id = :id"
                    " RETURNING id, name, kind, frequency, is_active"
                ),
                {**body.model_dump(), "id": head_id},
            )
        ).first()
    except IntegrityError as exc:
        raise conflict("a fee head with this name already exists") from exc
    if row is None:
        raise not_found("fee head")
    return FeeHead(**row._asdict())


async def _class_fees(
    db: CurrentTenantDB, access: Access, key: str, session_id: UUID, class_id: UUID | None = None
) -> list[ClassFees]:
    rows = await db.session.execute(
        text(
            "SELECT c.id AS class_id, c.name AS class_name, c.branch_id, f.fee_head_id,"
            " f.amount_minor FROM classes c"
            " LEFT JOIN fee_structures f ON f.class_id = c.id AND f.session_id = :s"
            "   AND f.amount_minor > 0"
            " WHERE (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
            " AND (CAST(:cls AS uuid) IS NULL OR c.id = :cls)"
            " ORDER BY c.level_order, c.name, c.id, f.fee_head_id"
        ),
        {"s": session_id, "scope": scope_ids(access, key), "cls": class_id},
    )
    out: dict[UUID, ClassFees] = {}
    for r in rows:
        item = out.get(r.class_id)
        if item is None:
            item = out[r.class_id] = ClassFees(
                class_id=r.class_id,
                class_name=r.class_name,
                branch_id=r.branch_id,
                editable=branch_in_scope(access, MANAGE, r.branch_id),
                items=[],
            )
        if r.fee_head_id is not None:
            item.items.append(ClassFeeItem(fee_head_id=r.fee_head_id, amount_minor=r.amount_minor))
    return list(out.values())


@router.get("/structures", operation_id="listClassFees")
async def list_class_fees(
    db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> list[ClassFees]:
    """The class fees of the current session, one entry per class."""
    session = await current_session(db.session)
    return await _class_fees(db, access, VIEW, session.id)


@router.put("/structures/{class_id}", operation_id="saveClassFees")
async def save_class_fees(
    class_id: UUID,
    body: ClassFeesSave,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> ClassFees:
    """Replace the class's fees: a head left out is no longer charged."""
    session = await current_session(db.session)
    if not await _class_fees(db, access, MANAGE, session.id, class_id):
        raise not_found("class")
    heads = [i.fee_head_id for i in body.items]
    if len(set(heads)) != len(heads):
        raise HTTPException(status_code=422, detail="a fee head appears twice")
    known = (
        await db.session.execute(
            text("SELECT count(*) FROM fee_heads WHERE id = ANY(:ids)"), {"ids": heads}
        )
    ).scalar_one()
    if known != len(heads):
        raise not_found("fee head")
    params = {"s": session.id, "c": class_id, "ids": heads}
    await db.session.execute(
        text(
            "INSERT INTO fee_structures (session_id, class_id, fee_head_id, amount_minor)"
            " SELECT :s, :c, r.head, r.amount"
            " FROM unnest(CAST(:ids AS uuid[]), CAST(:amounts AS bigint[])) AS r(head, amount)"
            " ON CONFLICT (tenant_id, session_id, class_id, fee_head_id)"
            " DO UPDATE SET amount_minor = excluded.amount_minor"
            " WHERE fee_structures.amount_minor <> excluded.amount_minor"
        ),
        {**params, "amounts": [i.amount_minor for i in body.items]},
    )
    await db.session.execute(
        text(
            "UPDATE fee_structures SET amount_minor = 0 WHERE session_id = :s AND class_id = :c"
            " AND amount_minor <> 0 AND NOT (fee_head_id = ANY(:ids))"
        ),
        params,
    )
    [saved] = await _class_fees(db, access, MANAGE, session.id, class_id)
    return saved
