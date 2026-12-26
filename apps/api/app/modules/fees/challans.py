"""Monthly challans: preview and generate for a class, list, detail, void.

A challan is never edited. Its items copy the head names and amounts at issue; it can only be
voided while unpaid. Generating again adds just the students who have none for that month.
Approved discounts become negative lines; earlier unpaid months are printed as "previous
balance" lines, which are not part of the total.
"""

from dataclasses import dataclass
from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.locks import SHORT_LOCK_WAIT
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
from app.modules.fees.discounts import FEES_CHANGED, amount_off, applicable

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
    amount_minor: int  # negative on a discount line
    adjustment_id: UUID | None = None  # the discount, on a discount line


class PlannedStudent(BaseModel):
    student_id: UUID
    admission_no: str
    name: str
    section_id: UUID
    section_name: str
    # exists = already has a challan for the month; held = none is issued, because a fixed
    # discount is now above the limit and needs approval (end it and ask again)
    state: Literal["new", "exists", "held"]
    discounts: list[ChallanItem] = []  # negative lines, only when new
    total_minor: int = 0  # this student's new challan; 0 unless new
    held_heads: list[str] = []


class Preview(BaseModel):
    period: str
    items: list[ChallanItem]  # what each new challan will carry
    challan_total_minor: int
    students: list[PlannedStudent]
    new_count: int
    existing_count: int
    held_count: int
    total_minor: int  # sum over the new challans


class Generated(BaseModel):
    created: int
    skipped_existing: int
    held_count: int  # not issued, see PlannedStudent.state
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


class PreviousBalance(BaseModel):
    challan_id: UUID  # the earlier challan
    challan_no: str
    period: str
    balance_minor: int  # what it still owed when this challan was issued


class ChallanDetail(ChallanRow):
    items: list[ChallanItem]
    payments: list[PaymentLine]
    previous_balance_minor: int  # unpaid amounts of earlier months (not part of total_minor)
    # printed snapshot taken at issue; total_payable_minor = total_minor + these
    previous_balances: list[PreviousBalance]
    total_payable_minor: int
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


async def plan(conn: Conn, body: GenerateRequest, *, lock: bool = False) -> Plan:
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
    students = [PlannedStudent(**r._asdict()) for r in rows]
    await _discount(conn, body.period, items, students, lock=lock)
    return Plan(session.id, items, students)


async def _discount(
    conn: Conn,
    period: str,
    items: list[ChallanItem],
    students: list[PlannedStudent],
    *,
    lock: bool,
) -> None:
    """Put each new student's discount lines and total on the plan."""
    new = {s.student_id: s for s in students if s.state == "new"}
    charges = {i.fee_head_id: i for i in items}
    for d in await applicable(conn, list(new), list(charges), period, lock=lock):
        student, charge = new[d.student_id], charges[d.fee_head_id]
        if d.held:
            student.state = "held"
            student.held_heads.append(charge.description)
        elif off := amount_off(d.type, d.value, charge.amount_minor):
            line = ChallanItem(
                fee_head_id=d.fee_head_id,
                description=charge.description,
                amount_minor=-off,
                adjustment_id=d.id,
            )
            student.discounts.append(line)
    gross = sum(i.amount_minor for i in items)
    for student in new.values():
        if student.state == "held":
            student.discounts = []
        else:
            student.total_minor = gross + sum(d.amount_minor for d in student.discounts)


_INSERT_LINES = (
    "INSERT INTO fee_challan_items (challan_id, fee_head_id, description, amount_minor,"
    " adjustment_id) SELECT :ch, r.head, r.name, r.amount, r.adj FROM unnest("
    " CAST(:heads AS uuid[]), CAST(:names AS text[]), CAST(:amounts AS bigint[]),"
    " CAST(:adjs AS uuid[])) AS r(head, name, amount, adj)"
)


async def _insert_lines(conn: Conn, challan_id: UUID, lines: list[ChallanItem]) -> None:
    if lines:
        await conn.execute(
            text(_INSERT_LINES),
            {
                "ch": challan_id,
                "heads": [i.fee_head_id for i in lines],
                "names": [i.description for i in lines],
                "amounts": [i.amount_minor for i in lines],
                "adjs": [i.adjustment_id for i in lines],
            },
        )


async def generate(conn: Conn, body: GenerateRequest, issue_date: date) -> Generated:
    """Create the missing challans. One run per class at a time."""
    if body.due_date < issue_date:
        raise HTTPException(status_code=422, detail="due date is before the issue date")
    await conn.execute(
        text("SELECT 1 FROM classes WHERE id = :c FOR NO KEY UPDATE"), {"c": body.class_id}
    )
    # read after the lock: sees an earlier run's challans
    planned = await plan(conn, body, lock=True)
    new = [s for s in planned.students if s.state == "new"]
    # payments and voids wait, so the previous balances stay true until commit (same lock
    # order as collection)
    await conn.execute(
        text("SELECT 1 FROM fee_challans WHERE student_id = ANY(:ids) ORDER BY id FOR UPDATE"),
        {"ids": [s.student_id for s in new]},
    )
    ids: list[UUID] = []
    total = 0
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
                    "total": student.total_minor,
                },
            )
        ).scalar_one_or_none()
        if challan_id is None:  # made meanwhile by another class's run (student moved)
            # hand the number back (the counter row is still ours): the fee check counts on it
            await conn.execute(
                text(
                    "UPDATE number_sequences SET last_value = last_value - 1 WHERE key = 'challan'"
                )
            )
            continue
        await _insert_lines(conn, challan_id, planned.items)
        await _insert_lines(conn, challan_id, student.discounts)  # after their charges
        await conn.execute(
            text(
                "INSERT INTO fee_challan_previous (challan_id, source_challan_id, balance_minor)"
                " SELECT :ch, c.id, c.total_minor - p.paid FROM fee_challans c"
                " CROSS JOIN LATERAL (SELECT coalesce(sum(a.amount_minor), 0)::bigint AS paid"
                "   FROM payment_allocations a WHERE a.challan_id = c.id) p"
                " WHERE c.student_id = :st AND c.voided_at IS NULL AND c.period < :p"
                "   AND c.total_minor > p.paid"
            ),
            {"ch": challan_id, "st": student.student_id, "p": body.period},
        )
        ids.append(challan_id)
        total += student.total_minor
    held = sum(s.state == "held" for s in planned.students)
    return Generated(
        created=len(ids),
        skipped_existing=len(planned.students) - len(ids) - held,
        held_count=held,
        total_minor=total,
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
    held = sum(s.state == "held" for s in planned.students)
    return Preview(
        period=body.period,
        items=planned.items,
        challan_total_minor=planned.challan_total,
        students=planned.students,
        new_count=new,
        existing_count=len(planned.students) - new - held,
        held_count=held,
        total_minor=sum(s.total_minor for s in planned.students),
    )


@router.post("/generate", operation_id="generateChallans", dependencies=[SHORT_LOCK_WAIT])
async def generate_challans(
    body: GenerateRequest, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> Generated:
    """Safe to repeat: students who already have a challan for the month are skipped."""
    await _check_class(db, access, body)
    try:
        return await generate(db.session, body, await school_today(db.session))
    except IntegrityError as exc:
        if "fee_discount:" not in str(exc.orig):
            raise
        raise conflict(FEES_CHANGED) from exc  # the whole run is rolled back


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


async def challan_detail(
    db: CurrentTenantDB, access: Access, key: str, challan_id: UUID
) -> ChallanDetail:
    return await detail_in(db, scope_ids(access, key), challan_id)


async def detail_in(
    db: CurrentTenantDB, scope: list[UUID] | None, challan_id: UUID
) -> ChallanDetail:
    """`scope` = branches of the student (None: the caller has checked the student itself)."""
    today = await school_today(db.session)
    found = await challans(db.session, today, scope, id=challan_id)
    if not found.items:
        raise not_found("challan")
    row = found.items[0]
    items = await db.session.execute(
        text(
            "SELECT fee_head_id, description, amount_minor, adjustment_id"
            " FROM fee_challan_items WHERE challan_id = :id"
            " ORDER BY lower(description), amount_minor DESC, id"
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
    previous = [
        PreviousBalance(**r._asdict())
        for r in await db.session.execute(
            text(
                "SELECT c.id AS challan_id, c.challan_no, c.period, v.balance_minor"
                " FROM fee_challan_previous v"
                " JOIN fee_challans c ON c.id = v.source_challan_id"
                " WHERE v.challan_id = :id ORDER BY c.period, c.id"
            ),
            {"id": challan_id},
        )
    ]
    return ChallanDetail(
        **row.model_dump(),
        items=[ChallanItem(**r._asdict()) for r in items],
        payments=[PaymentLine(**r._asdict()) for r in payments],
        previous_balance_minor=sum(
            c.balance_minor for c in all_of_student.items if c.period < row.period
        ),
        previous_balances=previous,
        total_payable_minor=row.total_minor + sum(p.balance_minor for p in previous),
        void_reason=void.void_reason,
        voided_at=void.voided_at,
    )


@router.get("/{challan_id}", operation_id="getChallan")
async def get_challan(
    challan_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> ChallanDetail:
    return await challan_detail(db, access, VIEW, challan_id)


@router.post("/{challan_id}/void", operation_id="voidChallan")
async def void_challan(
    challan_id: UUID,
    body: VoidRequest,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(REVERSE)],
) -> ChallanDetail:
    """Only an unpaid challan; a paid one needs its payments reversed first."""
    await challan_detail(db, access, REVERSE, challan_id)  # 404 outside the caller's branches
    await db.session.execute(
        text("SELECT 1 FROM fee_challans WHERE id = :id FOR UPDATE"), {"id": challan_id}
    )
    now = await challan_detail(db, access, REVERSE, challan_id)  # re-read under the lock
    if now.status == "void":
        raise conflict("challan is already void")
    if now.paid_minor:
        raise conflict("only an unpaid challan can be voided; reverse its payments first")
    await db.session.execute(
        text("UPDATE fee_challans SET void_reason = :r WHERE id = :id"),
        {"r": body.reason, "id": challan_id},
    )
    return await challan_detail(db, access, REVERSE, challan_id)
