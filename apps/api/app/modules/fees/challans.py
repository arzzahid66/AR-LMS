"""Monthly challans: preview and generate for a class, list, detail, void.

A challan is never edited. Its items copy the head names and amounts at issue; it can only be
voided while unpaid. Generating again adds just the students who have none for that month.
"""

from dataclasses import dataclass
from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.rbac import Access, guard, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.fees.common import (
    ERRORS,
    MANAGE,
    REVERSE,
    VIEW,
    ChallanRow,
    ChallanStatus,
    Conn,
    NoNul,
    Period,
    Reason,
    challans,
    conflict,
    current_session,
    next_number,
    school_today,
    scope_ids,
)

router = APIRouter(prefix="/challans", tags=["fees"], responses=ERRORS)


class GenerateRequest(BaseModel):
    class_id: UUID
    section_id: UUID | None = None  # None = the whole class
    period: Period
    due_date: date
    # Heads that are not monthly and should be charged in this run; monthly ones always are.
    extra_head_ids: list[UUID] = Field(default_factory=list, max_length=50)


class ChallanItem(BaseModel):
    fee_head_id: UUID
    description: str
    amount_minor: int


class PlannedStudent(BaseModel):
    student_id: UUID
    admission_no: str
    name: str
    section_id: UUID
    section_name: str
    state: Literal["new", "exists"]  # exists = already has a challan for the month


class Preview(BaseModel):
    period: str
    items: list[ChallanItem]  # what each new challan will carry
    challan_total_minor: int
    students: list[PlannedStudent]
    new_count: int
    existing_count: int
    total_minor: int  # sum over the new challans


class Generated(BaseModel):
    created: int
    skipped_existing: int
    total_minor: int
    challan_ids: list[UUID]


class ChallanPage(BaseModel):
    items: list[ChallanRow]
    total: int
    page: int
    page_size: int
    total_minor: int  # sums over every matching challan, void ones excluded
    paid_minor: int
    balance_minor: int


class PaymentLine(BaseModel):
    payment_id: UUID
    receipt_no: str
    amount_minor: int  # negative for a reversal
    received_at: datetime
    reverses_payment_id: UUID | None


class ChallanDetail(ChallanRow):
    items: list[ChallanItem]
    payments: list[PaymentLine]
    previous_balance_minor: int  # unpaid amounts of earlier months (not part of total_minor)
    void_reason: str | None
    voided_at: datetime | None


class VoidRequest(BaseModel):
    reason: Reason


@dataclass(frozen=True)
class Plan:
    session_id: UUID
    items: list[ChallanItem]
    students: list[PlannedStudent]

    @property
    def challan_total(self) -> int:
        return sum(i.amount_minor for i in self.items)


async def plan(conn: Conn, body: GenerateRequest) -> Plan:
    """What generating would do now. The caller has already checked access to the class."""
    session = await current_session(conn)
    if not f"{session.starts_on:%Y-%m}" <= body.period <= f"{session.ends_on:%Y-%m}":
        raise HTTPException(status_code=422, detail="month is outside the current session")
    heads = (
        await conn.execute(
            text(
                "SELECT h.id, h.name, h.frequency, h.is_active, coalesce(f.amount_minor, 0) AS amt"
                " FROM fee_heads h LEFT JOIN fee_structures f ON f.fee_head_id = h.id"
                "   AND f.session_id = :s AND f.class_id = :c"
                " ORDER BY lower(h.name)"
            ),
            {"s": session.id, "c": body.class_id},
        )
    ).all()
    extra = set(body.extra_head_ids)
    if extra - {h.id for h in heads if h.is_active and h.frequency != "monthly" and h.amt > 0}:
        raise HTTPException(
            status_code=422,
            detail="an extra head must be active, not monthly and have a fee for this class",
        )
    items = [
        ChallanItem(fee_head_id=h.id, description=h.name, amount_minor=h.amt)
        for h in heads
        if h.is_active and h.amt > 0 and (h.frequency == "monthly" or h.id in extra)
    ]
    if not items:
        raise conflict("no fees are set for this class")
    rows = await conn.execute(
        text(
            "SELECT st.id AS student_id, st.admission_no,"
            " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS name,"
            " sec.id AS section_id, sec.name AS section_name,"
            " CASE WHEN EXISTS (SELECT 1 FROM fee_challans ch WHERE ch.student_id = st.id"
            "   AND ch.period = :p AND ch.voided_at IS NULL) THEN 'exists' ELSE 'new' END AS state"
            " FROM enrollments e"
            " JOIN students st ON st.id = e.student_id AND st.status = 'active'"
            " JOIN sections sec ON sec.id = e.section_id"
            " WHERE e.session_id = :s AND e.status = 'enrolled' AND sec.class_id = :c"
            " AND (CAST(:sec AS uuid) IS NULL OR sec.id = :sec)"
            " ORDER BY sec.name, e.roll_no NULLS LAST, name, st.id"
        ),
        {"s": session.id, "c": body.class_id, "sec": body.section_id, "p": body.period},
    )
    return Plan(session.id, items, [PlannedStudent(**r._asdict()) for r in rows])


async def generate(conn: Conn, body: GenerateRequest, issue_date: date) -> Generated:
    """Create the missing challans. One run per class at a time."""
    if body.due_date < issue_date:
        raise HTTPException(status_code=422, detail="due date is before the issue date")
    await conn.execute(
        text("SELECT 1 FROM classes WHERE id = :c FOR NO KEY UPDATE"), {"c": body.class_id}
    )
    planned = await plan(conn, body)  # read after the lock: sees an earlier run's challans
    new = [s for s in planned.students if s.state == "new"]
    ids: list[UUID] = []
    for student in new:
        challan_id: UUID | None = (
            await conn.execute(
                text(
                    "INSERT INTO fee_challans (challan_no, student_id, session_id, section_id,"
                    " period, issue_date, due_date, total_minor) VALUES (:no, :st, :s, :sec, :p,"
                    " :issue, :due, :total) ON CONFLICT (tenant_id, student_id, period)"
                    " WHERE voided_at IS NULL DO NOTHING RETURNING id"
                ),
                {
                    "no": await next_number(conn, "challan", "CH"),
                    "st": student.student_id,
                    "s": planned.session_id,
                    "sec": student.section_id,
                    "p": body.period,
                    "issue": issue_date,
                    "due": body.due_date,
                    "total": planned.challan_total,
                },
            )
        ).scalar_one_or_none()
        if challan_id is None:  # made meanwhile by another class's run (student moved)
            continue
        await conn.execute(
            text(
                "INSERT INTO fee_challan_items (challan_id, fee_head_id, description,"
                " amount_minor) SELECT :ch, r.head, r.name, r.amount FROM unnest("
                " CAST(:heads AS uuid[]), CAST(:names AS text[]), CAST(:amounts AS bigint[]))"
                " AS r(head, name, amount)"
            ),
            {
                "ch": challan_id,
                "heads": [i.fee_head_id for i in planned.items],
                "names": [i.description for i in planned.items],
                "amounts": [i.amount_minor for i in planned.items],
            },
        )
        ids.append(challan_id)
    return Generated(
        created=len(ids),
        skipped_existing=len(planned.students) - len(ids),
        total_minor=len(ids) * planned.challan_total,
        challan_ids=ids,
    )


async def _check_class(db: CurrentTenantDB, access: Access, body: GenerateRequest) -> None:
    """404 unless the class (and section) exist in a branch where the caller manages fees."""
    found = (
        await db.session.execute(
            text(
                "SELECT 1 FROM classes c WHERE c.id = :c"
                " AND (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
                " AND (CAST(:sec AS uuid) IS NULL OR EXISTS (SELECT 1 FROM sections s"
                "   WHERE s.id = :sec AND s.class_id = c.id))"
            ),
            {"c": body.class_id, "sec": body.section_id, "scope": scope_ids(access, MANAGE)},
        )
    ).first()
    if found is None:
        raise not_found("class")


@router.post("/preview", operation_id="previewChallans")
async def preview_challans(
    body: GenerateRequest, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> Preview:
    """Writes nothing."""
    await _check_class(db, access, body)
    if body.due_date < await school_today(db.session):
        raise HTTPException(status_code=422, detail="due date is before the issue date")
    planned = await plan(db.session, body)
    new = sum(s.state == "new" for s in planned.students)
    return Preview(
        period=body.period,
        items=planned.items,
        challan_total_minor=planned.challan_total,
        students=planned.students,
        new_count=new,
        existing_count=len(planned.students) - new,
        total_minor=new * planned.challan_total,
    )


@router.post("/generate", operation_id="generateChallans")
async def generate_challans(
    body: GenerateRequest, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> Generated:
    """Safe to repeat: students who already have a challan for the month are skipped."""
    await _check_class(db, access, body)
    return await generate(db.session, body, await school_today(db.session))


@router.get("", operation_id="listChallans")
async def list_challans(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    period: Period | None = None,
    class_id: UUID | None = None,
    section_id: UUID | None = None,
    status: ChallanStatus | None = None,
    overdue: bool | None = None,
    q: Annotated[Annotated[str, NoNul] | None, Query(max_length=100)] = None,
    page: Annotated[int, Query(ge=1, le=10000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> ChallanPage:
    found = await challans(
        db.session,
        await school_today(db.session),
        scope_ids(access, VIEW),
        limit=page_size,
        offset=(page - 1) * page_size,
        period=period,
        cls=class_id,
        sec=section_id,
        status=status,
        overdue=overdue,
        q=f"%{q.strip()}%" if q and q.strip() else None,
    )
    return ChallanPage(page=page, page_size=page_size, **vars(found))


async def _detail(db: CurrentTenantDB, access: Access, key: str, challan_id: UUID) -> ChallanDetail:
    today = await school_today(db.session)
    scope = scope_ids(access, key)
    found = await challans(db.session, today, scope, id=challan_id)
    if not found.items:
        raise not_found("challan")
    row = found.items[0]
    items = await db.session.execute(
        text(
            "SELECT fee_head_id, description, amount_minor FROM fee_challan_items"
            " WHERE challan_id = :id ORDER BY lower(description), id"
        ),
        {"id": challan_id},
    )
    payments = await db.session.execute(
        text(
            "SELECT p.id AS payment_id, p.receipt_no, a.amount_minor, p.received_at,"
            " p.reverses_payment_id"
            " FROM payment_allocations a JOIN payments p ON p.id = a.payment_id"
            " WHERE a.challan_id = :id ORDER BY p.received_at, p.id"
        ),
        {"id": challan_id},
    )
    void = (
        await db.session.execute(
            text("SELECT void_reason, voided_at FROM fee_challans WHERE id = :id"),
            {"id": challan_id},
        )
    ).one()
    all_of_student = await challans(db.session, today, scope, student=row.student_id)
    return ChallanDetail(
        **row.model_dump(),
        items=[ChallanItem(**r._asdict()) for r in items],
        payments=[PaymentLine(**r._asdict()) for r in payments],
        previous_balance_minor=sum(
            c.balance_minor for c in all_of_student.items if c.period < row.period
        ),
        void_reason=void.void_reason,
        voided_at=void.voided_at,
    )


@router.get("/{challan_id}", operation_id="getChallan")
async def get_challan(
    challan_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> ChallanDetail:
    return await _detail(db, access, VIEW, challan_id)


@router.post("/{challan_id}/void", operation_id="voidChallan")
async def void_challan(
    challan_id: UUID,
    body: VoidRequest,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(REVERSE)],
) -> ChallanDetail:
    """Only an unpaid challan; a paid one needs its payments reversed first."""
    await _detail(db, access, REVERSE, challan_id)  # 404 outside the caller's branches
    await db.session.execute(
        text("SELECT 1 FROM fee_challans WHERE id = :id FOR UPDATE"), {"id": challan_id}
    )
    now = await _detail(db, access, REVERSE, challan_id)  # re-read under the lock
    if now.status == "void":
        raise conflict("challan is already void")
    if now.paid_minor:
        raise conflict("only an unpaid challan can be voided; reverse its payments first")
    await db.session.execute(
        text("UPDATE fee_challans SET void_reason = :r WHERE id = :id"),
        {"r": body.reason, "id": challan_id},
    )
    return await _detail(db, access, REVERSE, challan_id)
