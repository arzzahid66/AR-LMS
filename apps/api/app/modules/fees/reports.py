"""Read-only fee reports, each as JSON and CSV: collection (day closing), month summary and
class fee list.

Billed, paid, balance, status and overdue come from `common.challans`, so the reports agree
with the challan list and the defaulters. A collection date is the school's local date, as in
today's total. Branch scope is the student's branch, as everywhere in this module.
"""

import csv
import io
import unicodedata
from collections.abc import Callable, Iterable, Sequence
from datetime import date, datetime
from decimal import Decimal
from functools import cache
from typing import Annotated, Any
from uuid import UUID

import anyio
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core.academic import MAX_SESSION_MONTHS, session_too_long
from app.core.rbac import Access, guard, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.fees.common import (
    ERRORS,
    VIEW,
    ChallanRow,
    ChallanStatus,
    Period,
    challans,
    current_session,
    school_today,
    scope_ids,
)

# names and amounts must not stay in the browser cache of a shared office PC
NO_STORE = {"Cache-Control": "no-store"}


async def _no_store(response: Response) -> None:
    response.headers.update(NO_STORE)


router = APIRouter(
    prefix="/reports", tags=["fees"], responses=ERRORS, dependencies=[Depends(_no_store)]
)

MAX_DAYS = 366


@cache
def _workers() -> anyio.CapacityLimiter:
    return anyio.CapacityLimiter(2)  # more would only compete with the event loop for the GIL


async def _off_loop[**P, T](func: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    """Build large reports in a worker thread, so other requests are still answered."""
    return await anyio.to_thread.run_sync(lambda: func(*args, **kwargs), limiter=_workers())


class CollectionSum(BaseModel):
    received_minor: int = 0
    reversed_minor: int = 0  # positive: what was given back
    net_minor: int = 0  # received - reversed
    cash_minor: int = 0  # net
    bank_minor: int = 0  # net
    payment_count: int = 0
    reversal_count: int = 0


class DaySum(CollectionSum):
    date: date


class MethodSum(CollectionSum):
    method: str


class CashierSum(CollectionSum):
    cashier_id: UUID  # who entered it; a reversal counts for whoever reversed
    cashier_name: str


class CollectionLine(BaseModel):
    payment_id: UUID
    receipt_no: str
    date: date  # school timezone
    received_at: datetime
    student_id: UUID
    admission_no: str
    student_name: str
    method: str
    amount_minor: int  # negative on a reversal
    reference: str | None
    cashier_id: UUID
    cashier_name: str
    reverses_payment_id: UUID | None
    reverses_receipt_no: str | None
    reason: str | None


class CollectionReport(BaseModel):
    date_from: date
    date_to: date
    totals: CollectionSum  # this and the three breakdowns cover the whole range
    by_day: list[DaySum]
    by_method: list[MethodSum]
    by_cashier: list[CashierSum]
    lines: list[CollectionLine]  # one page, oldest first
    total_lines: int
    page: int
    page_size: int


class MonthSum(BaseModel):
    students: int = 0  # with a challan for the month
    billed_minor: int = 0
    collected_minor: int = 0
    outstanding_minor: int = 0
    overdue_minor: int = 0  # part of outstanding


class MonthSection(MonthSum):
    branch_name: str
    class_id: UUID
    class_name: str
    section_id: UUID
    section_name: str


class MonthSummary(BaseModel):
    period: str
    today: date
    sections: list[MonthSection]
    total: MonthSum


class Amounts(BaseModel):
    billed_minor: int = 0
    paid_minor: int = 0
    balance_minor: int = 0


class FeeCell(Amounts):
    challan_id: UUID
    challan_no: str
    status: ChallanStatus  # never void
    overdue: bool


class FeeListRow(BaseModel):
    student_id: UUID
    admission_no: str
    name: str
    student_status: str
    section_name: str  # of the latest challan here; not billed yet: of the enrolment
    cells: list[FeeCell | None]  # same order as `months`; None = not billed
    total: Amounts


class FeeList(BaseModel):
    session_id: UUID
    session_name: str
    branch_name: str
    class_id: UUID
    class_name: str
    months: list[str]
    rows: list[FeeListRow]
    month_totals: list[Amounts]  # same order as `months`
    total: Amounts


# ---------------------------------------------------------------- collection

_PAYMENTS = (
    "SELECT p.id AS payment_id, p.receipt_no, p.received_at,"
    " p.received_at AT TIME ZONE t.timezone AS local_at,"
    " p.student_id, st.admission_no,"
    " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS student_name,"
    " p.method, p.amount_minor, p.reference, p.received_by AS cashier_id,"
    " coalesce(s.name, u.username) AS cashier_name,"
    " p.reverses_payment_id, o.receipt_no AS reverses_receipt_no, p.reason"
    " FROM payments p"
    " JOIN tenants t ON t.id = p.tenant_id"
    " JOIN students st ON st.id = p.student_id"
    " JOIN users u ON u.id = p.received_by"
    " LEFT JOIN staff s ON s.user_id = p.received_by"
    " LEFT JOIN payments o ON o.id = p.reverses_payment_id"
    # local midnight to local midnight, written so the received_at index can be used
    " WHERE p.received_at >= CAST(:start AS date)::timestamp AT TIME ZONE t.timezone"
    "   AND p.received_at < (CAST(:end AS date) + 1)::timestamp AT TIME ZONE t.timezone"
    "   AND (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
    " ORDER BY p.received_at, p.id"
    " LIMIT :lim OFFSET :off"  # both NULL = every line
)

# The same payments as _PAYMENTS, summed: one row per day, method, cashier and direction.
_PAYMENT_SUMS = (
    "SELECT (p.received_at AT TIME ZONE t.timezone)::date AS day, p.method,"
    " p.received_by AS cashier_id, coalesce(s.name, u.username) AS cashier_name,"
    " p.reverses_payment_id IS NOT NULL AS reversal,"
    " sum(p.amount_minor)::bigint AS amount, count(*) AS n"
    " FROM payments p"
    " JOIN tenants t ON t.id = p.tenant_id"
    " JOIN students st ON st.id = p.student_id"
    " JOIN users u ON u.id = p.received_by"
    " LEFT JOIN staff s ON s.user_id = p.received_by"
    " WHERE p.received_at >= CAST(:start AS date)::timestamp AT TIME ZONE t.timezone"
    "   AND p.received_at < (CAST(:end AS date) + 1)::timestamp AT TIME ZONE t.timezone"
    "   AND (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
    " GROUP BY 1, 2, 3, 4, 5 ORDER BY 1"
)


def _range(access: Access, start: date, end: date) -> dict[str, Any]:
    if not 0 <= (end - start).days < MAX_DAYS:
        raise HTTPException(
            status_code=422, detail=f"choose a date range of 1 to {MAX_DAYS} days, from <= to"
        )
    return {"start": start, "end": end, "scope": scope_ids(access, VIEW)}


def _sums(
    groups: Iterable[Any],
) -> tuple[CollectionSum, dict[date, DaySum], dict[str, MethodSum], dict[UUID, CashierSum]]:
    totals = CollectionSum()
    days: dict[date, DaySum] = {}
    methods: dict[str, MethodSum] = {}
    cashiers: dict[UUID, CashierSum] = {}
    for g in groups:
        for total in (
            totals,
            days.setdefault(g.day, DaySum(date=g.day)),
            methods.setdefault(g.method, MethodSum(method=g.method)),
            cashiers.setdefault(
                g.cashier_id, CashierSum(cashier_id=g.cashier_id, cashier_name=g.cashier_name)
            ),
        ):
            if g.reversal:
                total.reversed_minor -= g.amount
                total.reversal_count += g.n
            else:
                total.received_minor += g.amount
                total.payment_count += g.n
            total.net_minor += g.amount
            if g.method == "cash":
                total.cash_minor += g.amount
            else:
                total.bank_minor += g.amount
    return totals, days, methods, cashiers


DateFrom = Annotated[date, Query(alias="from")]
DateTo = Annotated[date, Query(alias="to")]


@router.get("/collection", operation_id="getCollectionReport")
async def get_collection_report(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    date_from: DateFrom,
    date_to: DateTo,
    page: Annotated[int, Query(ge=1, le=10000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> CollectionReport:
    """Receipts and reversals dated by the day they were entered."""
    params = _range(access, date_from, date_to)
    totals, days, methods, cashiers = _sums(await db.session.execute(text(_PAYMENT_SUMS), params))
    lines = await db.session.execute(
        text(_PAYMENTS), {**params, "lim": page_size, "off": (page - 1) * page_size}
    )
    return CollectionReport(
        date_from=date_from,
        date_to=date_to,
        totals=totals,
        by_day=list(days.values()),
        by_method=sorted(methods.values(), key=lambda m: m.method),
        by_cashier=sorted(cashiers.values(), key=lambda c: (c.cashier_name, c.cashier_id)),
        lines=[CollectionLine(**r._asdict(), date=r.local_at.date()) for r in lines],
        total_lines=totals.payment_count + totals.reversal_count,
        page=page,
        page_size=page_size,
    )


# ---------------------------------------------------------------- month summary


async def _branch_names(db: CurrentTenantDB) -> dict[UUID, str]:
    """Class id -> branch name (two branches may both have a "Grade 1")."""
    rows = await db.session.execute(
        text("SELECT c.id, b.name FROM classes c JOIN branches b ON b.id = c.branch_id")
    )
    return {r.id: r.name for r in rows}


def _add_challan(total: MonthSum, c: ChallanRow) -> None:
    total.students += 1  # one challan per student and month
    total.billed_minor += c.total_minor
    total.collected_minor += c.paid_minor
    total.outstanding_minor += c.balance_minor
    total.overdue_minor += c.balance_minor if c.overdue else 0


@router.get("/month", operation_id="getMonthSummary")
async def get_month_summary(
    db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)], period: Period
) -> MonthSummary:
    """Per class and section as printed on the challan; void challans are left out."""
    today = await school_today(db.session)
    found = await challans(db.session, today, scope_ids(access, VIEW), period=period)
    branches = await _branch_names(db)
    total = MonthSum()
    sections: dict[UUID, MonthSection] = {}
    for c in found.items:  # already in class, section order
        if c.status == "void":
            continue
        section = sections.get(c.section_id) or sections.setdefault(
            c.section_id,
            MonthSection(
                branch_name=branches[c.class_id],
                class_id=c.class_id,
                class_name=c.class_name,
                section_id=c.section_id,
                section_name=c.section_name,
            ),
        )
        _add_challan(section, c)
        _add_challan(total, c)
    return MonthSummary(
        period=period,
        today=today,
        sections=sorted(sections.values(), key=lambda s: s.branch_name),  # stable
        total=total,
    )


# ---------------------------------------------------------------- fee list


def _months(start: date, end: date) -> list[str]:
    first, last = (d.year * 12 + d.month - 1 for d in (start, end))
    return [f"{m // 12}-{m % 12 + 1:02d}" for m in range(first, last + 1)]


def _add_cell(total: Amounts, cell: Amounts) -> None:
    total.billed_minor += cell.billed_minor
    total.paid_minor += cell.paid_minor
    total.balance_minor += cell.balance_minor


@router.get("/fee-list", operation_id="getFeeList")
async def get_fee_list(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    class_id: UUID,
    session_id: UUID | None = None,
) -> FeeList:
    """One row per student billed in this class (also if they have left or moved) or enrolled
    in it now. `session_id` defaults to the current session."""
    scope = scope_ids(access, VIEW)
    cls = (
        await db.session.execute(
            text(
                "SELECT c.name, b.name AS branch_name FROM classes c"
                " JOIN branches b ON b.id = c.branch_id WHERE c.id = :c"
                " AND (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
            ),
            {"c": class_id, "scope": scope},
        )
    ).first()
    if cls is None:
        raise not_found("class")
    if session_id is None:
        session_id = (await current_session(db.session)).id
    session = (
        await db.session.execute(
            text("SELECT name, starts_on, ends_on FROM academic_sessions WHERE id = :s"),
            {"s": session_id},
        )
    ).first()
    if session is None:
        raise not_found("session")
    if session_too_long(session.starts_on, session.ends_on):  # rows from before the limit
        detail = f"the session is longer than {MAX_SESSION_MONTHS} months; correct its dates"
        raise HTTPException(status_code=422, detail=detail)
    found = await challans(
        db.session,
        await school_today(db.session),
        scope,
        cls=class_id,
        session=session_id,
    )
    billed_ids = list({c.student_id for c in found.items if c.status != "void"})
    students = await db.session.execute(
        text(
            "SELECT st.id, st.admission_no, st.status,"
            " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS name,"
            " sec.name AS section_name"
            " FROM students st"
            " LEFT JOIN enrollments e ON e.student_id = st.id AND e.session_id = :s"
            "   AND e.status = 'enrolled' AND st.status = 'active'"
            "   AND e.section_id IN (SELECT id FROM sections WHERE class_id = :c)"
            " LEFT JOIN sections sec ON sec.id = e.section_id"
            " WHERE (st.id = ANY(:ids) OR e.id IS NOT NULL)"
            "   AND (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
        ),
        {"s": session_id, "c": class_id, "ids": billed_ids, "scope": scope},
    )
    head = FeeList(
        session_id=session_id,
        session_name=session.name,
        branch_name=cls.branch_name,
        class_id=class_id,
        class_name=cls.name,
        months=_months(session.starts_on, session.ends_on),
        rows=[],
        month_totals=[],
        total=Amounts(),
    )
    return await _off_loop(_fill_fee_list, head, found.items, students.all())


def _fill_fee_list(report: FeeList, items: list[ChallanRow], students: Sequence[Any]) -> FeeList:
    billed: dict[UUID, dict[str, ChallanRow]] = {}
    latest: dict[UUID, str] = {}  # section of the newest challan (rows come newest first)
    for c in items:
        if c.status != "void":
            billed.setdefault(c.student_id, {})[c.period] = c
            latest.setdefault(c.student_id, c.section_name)
    months = sorted(set(report.months).union(*(b.keys() for b in billed.values())))
    month_totals = [Amounts() for _ in months]
    total = Amounts()
    rows: list[FeeListRow] = []
    for st in students:
        row = FeeListRow(
            student_id=st.id,
            admission_no=st.admission_no,
            name=st.name,
            student_status=st.status,
            section_name=latest.get(st.id, st.section_name),
            cells=[],
            total=Amounts(),
        )
        mine = billed.get(st.id, {})
        for month, column in zip(months, month_totals, strict=True):
            challan = mine.get(month)
            if challan is None:
                row.cells.append(None)
                continue
            cell = FeeCell(
                challan_id=challan.id,
                challan_no=challan.challan_no,
                status=challan.status,
                overdue=challan.overdue,
                billed_minor=challan.total_minor,
                paid_minor=challan.paid_minor,
                balance_minor=challan.balance_minor,
            )
            row.cells.append(cell)
            for amounts in (row.total, column, total):
                _add_cell(amounts, cell)
        rows.append(row)
    rows.sort(key=lambda r: (r.section_name, r.name, r.admission_no))
    report.months, report.month_totals = months, month_totals
    report.rows, report.total = rows, total
    return report


# ---------------------------------------------------------------- CSV

Cell = str | int | Decimal | None  # str = typed by a person, int = a count, Decimal = rupees


class CsvResponse(Response):
    media_type = "text/csv"


def _rupees(minor: int) -> Decimal:
    return Decimal(minor).scaleb(-2)  # exact, always two decimals


FORMULA_STARTS = "=+-@\uff1d\uff0b\uff0d\uff20"  # and their full-width forms
# categories that show as nothing: spaces, line breaks, controls, format characters
INVISIBLE = {"Zs", "Zl", "Zp", "Cc", "Cf"}


def _safe(value: Cell) -> str | int | Decimal:
    """Text that a spreadsheet could run as a formula gets a leading apostrophe. Our own
    numbers are left as numbers."""
    if value is None:
        return ""
    if not isinstance(value, str) or not value or value[0].isalnum():  # most cells
        return value
    seen = next((c for c in value if unicodedata.category(c) not in INVISIBLE), "")
    if unicodedata.category(value[0]) == "Cc" or (seen and seen in FORMULA_STARTS):
        return "'" + value
    return value


def _csv(filename: str, header: Sequence[str], rows: Iterable[Sequence[Cell]]) -> CsvResponse:
    out = io.StringIO()
    out.write("\ufeff")  # Excel reads Urdu names as UTF-8 only with a BOM
    # every text is quoted, so a ";" cannot start a new cell where Excel splits on it
    writer = csv.writer(out, quoting=csv.QUOTE_NONNUMERIC)
    writer.writerow(header)
    writer.writerows([_safe(v) for v in row] for row in rows)
    return CsvResponse(
        out.getvalue(),
        headers={"Content-Disposition": f'attachment; filename="{filename}"', **NO_STORE},
    )


@router.get("/collection.csv", operation_id="downloadCollectionReport", response_class=CsvResponse)
async def download_collection_report(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    date_from: DateFrom,
    date_to: DateTo,
) -> CsvResponse:
    """Every line of the range, then the net total."""
    params = {**_range(access, date_from, date_to), "lim": None, "off": None}
    rows = (await db.session.execute(text(_PAYMENTS), params)).all()
    return await _off_loop(_collection_csv, f"collection-{date_from}-to-{date_to}.csv", rows)


def _collection_csv(filename: str, rows: Sequence[Any]) -> CsvResponse:
    lines: list[list[Cell]] = [
        [
            r.local_at.date().isoformat(),
            r.local_at.time().isoformat("minutes"),
            r.receipt_no,
            "Payment" if r.reverses_payment_id is None else "Reversal",
            r.admission_no,
            r.student_name,
            r.method,
            r.reference,
            r.cashier_name,
            _rupees(r.amount_minor),
            r.reverses_receipt_no,
            r.reason,
        ]
        for r in rows
    ]
    net = _rupees(sum(r.amount_minor for r in rows))
    lines.append(["Total", "", "", "", "", "", "", "", "", net, "", ""])
    header = (
        "Date,Time,Receipt no,Type,Admission no,Student,Method,Reference,Cashier,Amount (Rs),"
        "Reverses receipt,Reason"
    )
    return _csv(filename, header.split(","), lines)


@router.get("/month.csv", operation_id="downloadMonthSummary", response_class=CsvResponse)
async def download_month_summary(
    db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)], period: Period
) -> CsvResponse:
    report = await get_month_summary(db, access, period)

    def line(first: list[Cell], s: MonthSum) -> list[Cell]:
        amounts = (s.billed_minor, s.collected_minor, s.outstanding_minor, s.overdue_minor)
        return [*first, s.students, *map(_rupees, amounts)]

    rows = [line([s.branch_name, s.class_name, s.section_name], s) for s in report.sections]
    rows.append(line(["Total", "", ""], report.total))
    header = (
        "Branch,Class,Section,Students billed,Billed (Rs),Collected (Rs),Outstanding (Rs),"
        "Overdue (Rs)"
    )
    return _csv(f"fee-month-{period}.csv", header.split(","), rows)


@router.get("/fee-list.csv", operation_id="downloadFeeList", response_class=CsvResponse)
async def download_fee_list(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    class_id: UUID,
    session_id: UUID | None = None,
) -> CsvResponse:
    """Per month: billed, paid, balance, status (empty when not billed)."""
    report = await get_fee_list(db, access, class_id, session_id)
    return await _off_loop(_fee_list_csv, report)


def _fee_list_csv(report: FeeList) -> CsvResponse:
    def money(a: Amounts) -> list[Cell]:
        return [_rupees(a.billed_minor), _rupees(a.paid_minor), _rupees(a.balance_minor)]

    header = ["Admission no", "Student", "Section", "Student status"]
    for month in report.months:
        header += [f"{month} {column}" for column in ("billed", "paid", "balance", "status")]
    header += ["Total billed", "Total paid", "Total balance"]
    rows: list[list[Cell]] = []
    for r in report.rows:
        line: list[Cell] = [r.admission_no, r.name, r.section_name, r.student_status]
        for cell in r.cells:
            line += [*money(cell), cell.status] if cell else [None] * 4
        rows.append(line + money(r.total))
    last: list[Cell] = ["Total", "", "", ""]
    for column in report.month_totals:
        last += [*money(column), None]
    rows.append(last + money(report.total))
    return _csv(f"fee-list-{report.class_id}.csv", header, rows)
