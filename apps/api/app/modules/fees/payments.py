"""Counter collection, receipts, reversal, student fee history, defaulters, today's total.

Payments are inserted, never changed. A wrong one is reversed: a second payment with the
opposite amount and allocations, linked to the first, with a reason (RULES R4.2).
"""

from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.fees.common import (
    ERRORS,
    MANAGE,
    MAX_AMOUNT,
    REVERSE,
    VIEW,
    ChallanRow,
    Conn,
    NoNul,
    Reason,
    challans,
    conflict,
    guardian_phone,
    next_number,
    school_today,
    scope_ids,
)

router = APIRouter(tags=["fees"], responses=ERRORS)

Method = Literal["cash", "bank"]
SEARCH_LIMIT = 20


class PaymentCreate(BaseModel):
    student_id: UUID
    amount_minor: Annotated[int, Field(strict=True, gt=0, le=MAX_AMOUNT)]
    method: Method
    reference: Annotated[str, Field(max_length=100), NoNul] | None = None  # required for bank
    # Made once per collection form; a retry with the same key returns the same receipt.
    idempotency_key: UUID


class ReverseRequest(BaseModel):
    reason: Reason


class Allocation(BaseModel):
    challan_id: UUID
    challan_no: str
    period: str
    amount_minor: int  # negative on a reversal
    challan_total_minor: int
    challan_balance_minor: int  # as of now


class Payment(BaseModel):
    id: UUID
    receipt_no: str
    student_id: UUID
    method: Method
    amount_minor: int  # negative on a reversal
    reference: str | None
    received_at: datetime
    received_by_name: str
    reason: str | None  # why it was reversed (set on the reversing entry)
    reverses_payment_id: UUID | None
    reverses_receipt_no: str | None
    reversed_by_payment_id: UUID | None
    reversed_by_receipt_no: str | None
    received_today: bool  # in the school's timezone
    allocations: list[Allocation]


class Receipt(Payment):
    admission_no: str
    student_name: str
    class_name: str | None
    section_name: str | None
    outstanding_minor: int  # everything the student still owes, as of now
    earlier_unpaid_minor: int  # of that, months before the current one
    can_reverse: bool


class FeeStudent(BaseModel):
    student_id: UUID
    admission_no: str
    name: str
    status: str
    class_name: str | None
    section_name: str | None
    balance_minor: int


class FeeStudentMatch(FeeStudent):
    more_matches: bool  # true on every row when the search had more than these


class StudentFees(FeeStudent):
    class_id: UUID | None
    guardian_name: str | None
    guardian_phone: str | None  # masked or hidden unless the caller may see it
    overdue_minor: int
    earlier_unpaid_minor: int  # months before the current one
    challans: list[ChallanRow]  # newest month first; collect pays the oldest first
    payments: list[Payment]  # newest first, reversals included
    can_collect: bool
    can_reverse: bool


class Defaulter(BaseModel):
    student_id: UUID
    admission_no: str
    name: str
    class_name: str | None
    section_name: str | None
    guardian_name: str | None
    guardian_phone: str | None
    months: int  # challans past their due date with a balance
    periods: list[str]
    oldest_due_date: date
    overdue_minor: int
    balance_minor: int  # including amounts not yet due


class Defaulters(BaseModel):
    today: date
    count: int
    total_overdue_minor: int
    items: list[Defaulter]


class Collection(BaseModel):
    date: date
    cash_minor: int  # net: reversals entered today are subtracted
    bank_minor: int
    total_minor: int
    payment_count: int
    reversal_count: int


# ---------------------------------------------------------------- writes (also used by the seed)


async def _lock_challans(conn: Conn, student_id: UUID) -> None:
    """Every collection and reversal of one student waits here (same order: no deadlock)."""
    await conn.execute(
        text("SELECT 1 FROM fee_challans WHERE student_id = :s ORDER BY id FOR UPDATE"),
        {"s": student_id},
    )


async def collect(
    conn: Conn,
    body: PaymentCreate,
    received_by: UUID,
    received_at: datetime | None = None,
) -> tuple[UUID, bool]:
    """Record a payment against the oldest open challans. Returns (payment id, was a retry).
    `received_at` is for the dev seed: the database ignores it from the app role."""
    reference = (body.reference or "").strip() or None
    if body.method == "bank" and reference is None:
        raise HTTPException(status_code=422, detail="a bank payment needs a reference")
    await _lock_challans(conn, body.student_id)
    earlier = (
        await conn.execute(
            text(
                "SELECT id, student_id, amount_minor, method, reference FROM payments"
                " WHERE idempotency_key = :k"
            ),
            {"k": body.idempotency_key},
        )
    ).first()
    if earlier is not None:
        same = (body.student_id, body.amount_minor, body.method, reference)
        if (earlier.student_id, earlier.amount_minor, earlier.method, earlier.reference) != same:
            raise conflict("this request key was already used for a different payment")
        return earlier.id, True

    found = await challans(conn, await school_today(conn), None, student=body.student_id)
    due = sorted(
        (c for c in found.items if c.balance_minor > 0),
        key=lambda c: (c.period, c.issue_date, c.id),
    )
    if body.amount_minor > sum(c.balance_minor for c in due):
        raise conflict("amount is more than the balance")
    payment_id: UUID | None = (
        await conn.execute(
            text(
                "INSERT INTO payments (receipt_no, student_id, method, amount_minor, reference,"
                " received_by, received_at, idempotency_key) VALUES (:no, :s, :m, :a, :ref, :by,"
                " coalesce(CAST(:at AS timestamptz), now()), :k)"
                " ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id"
            ),
            {
                "no": await next_number(conn, "receipt", "RCP"),
                "s": body.student_id,
                "m": body.method,
                "a": body.amount_minor,
                "ref": reference,
                "by": received_by,
                "at": received_at,
                "k": body.idempotency_key,
            },
        )
    ).scalar_one_or_none()
    if payment_id is None:  # the same key raced in for another student
        raise conflict("this request key was already used for a different payment")
    left = body.amount_minor
    for challan in due:
        part = min(left, challan.balance_minor)
        await conn.execute(
            text(
                "INSERT INTO payment_allocations (payment_id, challan_id, amount_minor)"
                " VALUES (:p, :c, :a)"
            ),
            {"p": payment_id, "c": challan.id, "a": part},
        )
        left -= part
        if not left:
            break
    return payment_id, False


async def reverse(conn: Conn, payment_id: UUID, reason: str, received_by: UUID) -> UUID:
    """The caller has checked that the payment is in their branches."""
    original = (
        await conn.execute(
            text(
                "SELECT student_id, method, amount_minor, reference, reverses_payment_id"
                " FROM payments WHERE id = :id"
            ),
            {"id": payment_id},
        )
    ).one()
    if original.reverses_payment_id is not None:
        raise conflict("a reversal cannot be reversed; collect the payment again")
    await _lock_challans(conn, original.student_id)
    if (
        await conn.execute(
            text("SELECT 1 FROM payments WHERE reverses_payment_id = :id"), {"id": payment_id}
        )
    ).first():
        raise conflict("this payment is already reversed")
    new_id: UUID = (
        await conn.execute(
            text(
                "INSERT INTO payments (receipt_no, student_id, method, amount_minor, reference,"
                " received_by, reverses_payment_id, reason) VALUES (:no, :s, :m, :a, :ref, :by,"
                " :orig, :reason) RETURNING id"
            ),
            {
                "no": await next_number(conn, "receipt", "RCP"),
                "s": original.student_id,
                "m": original.method,
                "a": -original.amount_minor,
                "ref": original.reference,
                "by": received_by,
                "orig": payment_id,
                "reason": reason,
            },
        )
    ).scalar_one()
    await conn.execute(
        text(
            "INSERT INTO payment_allocations (payment_id, challan_id, amount_minor)"
            " SELECT :new, challan_id, -amount_minor FROM payment_allocations"
            " WHERE payment_id = :orig"
        ),
        {"new": new_id, "orig": payment_id},
    )
    return new_id


# ---------------------------------------------------------------- reads


async def _payments(
    db: CurrentTenantDB, student_id: UUID, payment_id: UUID | None = None
) -> list[Payment]:
    rows = await db.session.execute(
        text(
            "SELECT p.id, p.receipt_no, p.student_id, p.method, p.amount_minor, p.reference,"
            " p.received_at, coalesce(s.name, u.username) AS received_by_name, p.reason,"
            " p.reverses_payment_id, o.receipt_no AS reverses_receipt_no,"
            " r.id AS reversed_by_payment_id, r.receipt_no AS reversed_by_receipt_no,"
            " (p.received_at AT TIME ZONE t.timezone)::date"
            "   = (now() AT TIME ZONE t.timezone)::date AS received_today"
            " FROM payments p"
            " JOIN tenants t ON t.id = p.tenant_id"
            " JOIN users u ON u.id = p.received_by"
            " LEFT JOIN staff s ON s.user_id = p.received_by"
            " LEFT JOIN payments o ON o.id = p.reverses_payment_id"
            " LEFT JOIN payments r ON r.reverses_payment_id = p.id"
            " WHERE p.student_id = :s AND (CAST(:id AS uuid) IS NULL OR p.id = :id)"
            " ORDER BY p.received_at DESC, p.id DESC"
        ),
        {"s": student_id, "id": payment_id},
    )
    payments = {r.id: Payment(**r._asdict(), allocations=[]) for r in rows}
    lines = await db.session.execute(
        text(
            "SELECT a.payment_id, a.challan_id, ch.challan_no, ch.period, a.amount_minor,"
            " ch.total_minor AS challan_total_minor,"
            " CASE WHEN ch.voided_at IS NOT NULL THEN 0 ELSE ch.total_minor - (SELECT"
            "   coalesce(sum(x.amount_minor), 0)::bigint FROM payment_allocations x"
            "   WHERE x.challan_id = ch.id) END AS challan_balance_minor"
            " FROM payment_allocations a JOIN fee_challans ch ON ch.id = a.challan_id"
            " WHERE a.payment_id = ANY(:ids) ORDER BY ch.period, ch.id"
        ),
        {"ids": list(payments)},
    )
    for r in lines:
        d = r._asdict()
        payments[d.pop("payment_id")].allocations.append(Allocation(**d))
    return list(payments.values())


_STUDENTS = (
    "SELECT st.id AS student_id, st.admission_no, st.branch_id, st.status,"
    " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS name,"
    " c.id AS class_id, c.name AS class_name, sec.name AS section_name,"
    " g.name AS guardian_name, g.phone AS guardian_phone,"
    " coalesce((SELECT sum(ch.total_minor) FROM fee_challans ch"
    "     WHERE ch.student_id = st.id AND ch.voided_at IS NULL), 0)"
    "   - coalesce((SELECT sum(a.amount_minor) FROM payment_allocations a"
    "     JOIN fee_challans ch ON ch.id = a.challan_id"
    "     WHERE ch.student_id = st.id AND ch.voided_at IS NULL), 0) AS balance_minor"
    " FROM students st"
    " LEFT JOIN academic_sessions cur ON cur.is_current"
    " LEFT JOIN enrollments e ON e.student_id = st.id AND e.session_id = cur.id"
    "   AND e.status = 'enrolled'"
    " LEFT JOIN sections sec ON sec.id = e.section_id"
    " LEFT JOIN classes c ON c.id = sec.class_id"
    " LEFT JOIN LATERAL (SELECT trim(g.first_name || ' ' || coalesce(g.last_name, '')) AS name,"
    "   g.phone FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id"
    "   WHERE sg.student_id = st.id ORDER BY sg.is_primary DESC, sg.id LIMIT 1) g ON true"
    " WHERE (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
    "   AND (CAST(:id AS uuid) IS NULL OR st.id = :id)"
    "   AND (CAST(:ids AS uuid[]) IS NULL OR st.id = ANY(:ids))"
    "   AND (CAST(:cls AS uuid) IS NULL OR c.id = :cls)"
    "   AND (CAST(:sec AS uuid) IS NULL OR sec.id = :sec)"
    "   AND (CAST(:bid AS uuid) IS NULL OR st.branch_id = :bid)"
    "   AND (CAST(:q AS text) IS NULL OR st.admission_no ILIKE :q"
    "     OR (st.first_name || ' ' || coalesce(st.last_name, '')) ILIKE :q"
    "     OR EXISTS (SELECT 1 FROM fee_challans ch"
    "       WHERE ch.student_id = st.id AND ch.challan_no ILIKE :q))"
    " ORDER BY name, st.admission_no LIMIT :lim"
)


async def _students(
    db: CurrentTenantDB, scope: list[UUID] | None, *, limit: int | None = None, **filters: Any
) -> list[Any]:
    params: dict[str, Any] = dict.fromkeys(("id", "ids", "cls", "sec", "bid", "q"))
    params.update(filters, scope=scope, lim=limit)
    return list((await db.session.execute(text(_STUDENTS), params)).all())


async def student_balance(db: CurrentTenantDB, student_id: UUID) -> int:
    """What the collect page shows as owed. The caller has checked access to the student."""
    [row] = await _students(db, None, id=student_id)
    return int(row.balance_minor)


async def _student(db: CurrentTenantDB, access: Access, key: str, student_id: UUID) -> Any:
    rows = await _students(db, scope_ids(access, key), id=student_id)
    if not rows:
        raise not_found("student")
    return rows[0]


async def _receipt(db: CurrentTenantDB, access: Access, key: str, payment_id: UUID) -> Receipt:
    student_id = (
        await db.session.execute(
            text("SELECT student_id FROM payments WHERE id = :id"), {"id": payment_id}
        )
    ).scalar_one_or_none()
    rows = [] if student_id is None else await _students(db, scope_ids(access, key), id=student_id)
    if not rows:
        raise not_found("payment")
    student = rows[0]
    [payment] = await _payments(db, student.student_id, payment_id)
    today = await school_today(db.session)
    owed = await challans(db.session, today, None, student=student.student_id)
    return Receipt(
        **payment.model_dump(),
        admission_no=student.admission_no,
        student_name=student.name,
        class_name=student.class_name,
        section_name=student.section_name,
        outstanding_minor=owed.balance_minor,
        earlier_unpaid_minor=sum(
            c.balance_minor for c in owed.items if c.period < f"{today:%Y-%m}"
        ),
        can_reverse=payment.reverses_payment_id is None
        and payment.reversed_by_payment_id is None
        and branch_in_scope(access, REVERSE, student.branch_id),
    )


@router.post("/payments", status_code=201, operation_id="collectPayment")
async def collect_payment(
    body: PaymentCreate,
    response: Response,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> Receipt:
    """Pays the oldest month first. 201 for a new payment, 200 when the same request key is
    sent again (same receipt, nothing written)."""
    await _student(db, access, MANAGE, body.student_id)
    payment_id, repeated = await collect(db.session, body, access.user_id)
    if repeated:
        response.status_code = 200
    return await _receipt(db, access, MANAGE, payment_id)


@router.get("/payments/{payment_id}", operation_id="getReceipt")
async def get_receipt(
    payment_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> Receipt:
    return await _receipt(db, access, VIEW, payment_id)


@router.post("/payments/{payment_id}/reverse", status_code=201, operation_id="reversePayment")
async def reverse_payment(
    payment_id: UUID,
    body: ReverseRequest,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(REVERSE)],
) -> Receipt:
    """Returns the reversing entry. The original stays visible."""
    await _receipt(db, access, REVERSE, payment_id)  # 404 outside the caller's branches
    new_id = await reverse(db.session, payment_id, body.reason, access.user_id)
    return await _receipt(db, access, REVERSE, new_id)


@router.get("/students", operation_id="searchFeeStudents")
async def search_fee_students(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    q: Annotated[str, Query(min_length=1, max_length=100), NoNul],
) -> list[FeeStudentMatch]:
    """By name, admission number or challan number (first 20 matches; `more_matches` says
    there are others)."""
    rows = await _students(db, scope_ids(access, VIEW), q=f"%{q.strip()}%", limit=SEARCH_LIMIT + 1)
    more = len(rows) > SEARCH_LIMIT
    return [FeeStudentMatch(**r._asdict(), more_matches=more) for r in rows[:SEARCH_LIMIT]]


@router.get("/students/{student_id}", operation_id="getStudentFees")
async def get_student_fees(
    student_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> StudentFees:
    student = await _student(db, access, VIEW, student_id)
    today = await school_today(db.session)
    found = await challans(db.session, today, None, student=student_id)
    return StudentFees(
        student_id=student_id,
        admission_no=student.admission_no,
        name=student.name,
        status=student.status,
        class_id=student.class_id,
        class_name=student.class_name,
        section_name=student.section_name,
        balance_minor=int(student.balance_minor),
        guardian_name=student.guardian_name,
        guardian_phone=guardian_phone(access, student.branch_id, student.guardian_phone),
        overdue_minor=sum(c.balance_minor for c in found.items if c.overdue),
        earlier_unpaid_minor=sum(
            c.balance_minor for c in found.items if c.period < f"{today:%Y-%m}"
        ),
        challans=found.items,
        payments=await _payments(db, student_id),
        can_collect=branch_in_scope(access, MANAGE, student.branch_id),
        can_reverse=branch_in_scope(access, REVERSE, student.branch_id),
    )


@router.get("/defaulters", operation_id="listDefaulters")
async def list_defaulters(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    class_id: UUID | None = None,
    section_id: UUID | None = None,
    branch_id: UUID | None = None,
) -> Defaulters:
    """Students with an unpaid amount past its due date, largest first."""
    today = await school_today(db.session)
    scope = scope_ids(access, VIEW)
    late: dict[UUID, list[ChallanRow]] = {}
    for c in (await challans(db.session, today, scope, overdue=True)).items:
        late.setdefault(c.student_id, []).append(c)
    students = await _students(
        db, scope, ids=list(late), cls=class_id, sec=section_id, bid=branch_id
    )
    items = [
        Defaulter(
            student_id=s.student_id,
            admission_no=s.admission_no,
            name=s.name,
            class_name=s.class_name,
            section_name=s.section_name,
            guardian_name=s.guardian_name,
            # they make the reminder calls (RULES R4.7); others follow the student-record rule
            guardian_phone=s.guardian_phone
            if branch_in_scope(access, MANAGE, s.branch_id)
            else guardian_phone(access, s.branch_id, s.guardian_phone),
            months=len(late[s.student_id]),
            periods=sorted(c.period for c in late[s.student_id]),
            oldest_due_date=min(c.due_date for c in late[s.student_id]),
            overdue_minor=sum(c.balance_minor for c in late[s.student_id]),
            balance_minor=int(s.balance_minor),
        )
        for s in students
    ]
    items.sort(key=lambda d: (-d.overdue_minor, d.name, d.admission_no))
    return Defaulters(
        today=today,
        count=len(items),
        total_overdue_minor=sum(d.overdue_minor for d in items),
        items=items,
    )


@router.get("/collections/today", operation_id="getTodayCollection")
async def get_today_collection(
    db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> Collection:
    """What was taken today (school timezone), per method, net of today's reversals."""
    today = await school_today(db.session)
    row = (
        await db.session.execute(
            text(
                "SELECT"
                " coalesce(sum(p.amount_minor) FILTER (WHERE p.method = 'cash'), 0) AS cash,"
                " coalesce(sum(p.amount_minor) FILTER (WHERE p.method = 'bank'), 0) AS bank,"
                " count(*) FILTER (WHERE p.reverses_payment_id IS NULL) AS paid,"
                " count(p.reverses_payment_id) AS reversed"
                " FROM payments p JOIN students st ON st.id = p.student_id"
                " JOIN tenants t ON t.id = p.tenant_id"
                " WHERE (p.received_at AT TIME ZONE t.timezone)::date = :d"
                " AND (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
            ),
            {"d": today, "scope": scope_ids(access, VIEW)},
        )
    ).one()
    return Collection(
        date=today,
        cash_minor=int(row.cash),
        bank_minor=int(row.bank),
        total_minor=int(row.cash) + int(row.bank),
        payment_count=row.paid,
        reversal_count=row.reversed,
    )
