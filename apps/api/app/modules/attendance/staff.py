"""Staff attendance, marked by the office (permissions staff.view / staff.manage).

Teachers hold attendance.* for their students, so none of these routes accepts it. Branch
scoped: another branch answers 404. Today is the school's timezone. As with students, only an
office caller (`academics.manage` in the branch) may change a past day, from the start of the
current session on (also after its end: staff work between sessions), and must say why; the
reason goes to the audit log. A staff member without a row is unmarked,
never absent.

A record keeps the branch and the shift it was first marked with, so a later move or shift
change does not rewrite it. Late minutes exist only for P and L with a check-in and a shift
start. `version` stops two people saving one sheet from silently overwriting each other.
"""

from datetime import date, datetime, time, timedelta
from typing import Annotated, Any, Self
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text

from app.core.csvfile import NO_STORE, Cell, CsvResponse, csv_response
from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.schemas import ApiError, LocalTime
from app.core.tenancy import CurrentTenantDB, set_audit_reason
from app.modules.attendance.records import OFFICE, Counts, Status

VIEW = "staff.view"
MANAGE = "staff.manage"


async def _no_store(response: Response) -> None:
    response.headers.update(NO_STORE)


router = APIRouter(
    prefix="/staff",
    tags=["attendance: staff"],
    dependencies=[Depends(_no_store)],
    responses={
        403: {"model": ApiError, "description": "Permission denied, module off, or past day"},
        404: {"model": ApiError, "description": "Not found (also outside your branches)"},
        409: {"model": ApiError, "description": "Someone else changed these records; reload"},
    },
)

Day = date  # for fields named `date`, which would shadow the type
Month = Annotated[str | None, Query(pattern=r"^[1-9]\d{3}-(0[1-9]|1[0-2])$")]


class StaffRow(BaseModel):
    staff_id: UUID
    employee_no: str
    name: str
    designation: str | None
    active: bool
    is_self: bool  # the caller's own staff record
    shift_start: time | None  # the record's shift; the current one while unmarked
    shift_end: time | None
    status: Status | None  # None = not marked
    check_in: time | None
    check_out: time | None
    note: str | None
    late_minutes: int | None
    worked_minutes: int | None
    version: int | None  # send it back when saving
    marked_by_name: str | None
    marked_at: datetime | None


class StaffSheet(BaseModel):
    branch_id: UUID
    date: Day
    today: Day
    editable: bool
    reason_required: bool  # a past day
    staff: list[StaffRow]


class StaffRecord(BaseModel):
    staff_id: UUID
    status: Status
    check_in: LocalTime | None = None
    check_out: LocalTime | None = None
    note: str | None = Field(default=None, max_length=500)
    version: int | None = None  # as loaded; None = there was no record

    @model_validator(mode="after")
    def _times(self) -> Self:
        if self.status in ("A", "LV") and (self.check_in or self.check_out):
            raise ValueError("an absent or on-leave staff member has no check-in or check-out")
        if self.check_in and self.check_out and self.check_out < self.check_in:
            raise ValueError("check_out is before check_in")
        self.note = (self.note or "").strip() or None
        return self


class StaffSheetSave(BaseModel):
    branch_id: UUID
    date: Day
    reason: str | None = Field(default=None, max_length=500)
    records: list[StaffRecord] = Field(min_length=1, max_length=1000)


class StaffDay(BaseModel):
    status: Status
    late_minutes: int | None
    marked_by_name: str
    self_marked: bool  # marked by the staff member's own login


class StaffTotals(Counts):
    unmarked: int = 0  # days the branch's sheet was used and this person was left out
    late_minutes: int = 0


class ReportMember(BaseModel):
    staff_id: UUID
    employee_no: str
    name: str
    designation: str | None
    active: bool
    days: dict[date, StaffDay]  # only marked days
    unmarked_dates: list[date]
    totals: StaffTotals


class StaffReport(BaseModel):
    branch_id: UUID
    month: str
    today: date
    marked_dates: list[date]
    staff: list[ReportMember]


class MemberDay(StaffDay):
    date: Day
    branch_id: UUID
    check_in: time | None
    check_out: time | None
    worked_minutes: int | None
    shift_start: time | None
    shift_end: time | None
    note: str | None
    marked_at: datetime


class MemberMonth(BaseModel):
    staff_id: UUID
    employee_no: str
    name: str
    designation: str | None
    active: bool
    month: str
    today: date
    days: list[MemberDay]
    unmarked_dates: list[date]
    totals: StaffTotals


def _minutes(value: time) -> int:
    return value.hour * 60 + value.minute


def _late(status: str, check_in: time | None, shift_start: time | None) -> int | None:
    """Never a guess: no check-in or no shift means unknown, as does which half a half day is."""
    if status not in ("P", "L") or check_in is None or shift_start is None:
        return None
    return max(0, _minutes(check_in) - _minutes(shift_start))


def _worked(check_in: time | None, check_out: time | None) -> int | None:
    if check_in is None or check_out is None:
        return None
    return _minutes(check_out) - _minutes(check_in)


async def _today(db: CurrentTenantDB) -> date:
    today: date = (
        await db.session.execute(text("SELECT (now() AT TIME ZONE timezone)::date FROM tenants"))
    ).scalar_one()
    return today


async def _branch(db: CurrentTenantDB, access: Access, key: str, branch_id: UUID) -> None:
    found = (
        await db.session.execute(text("SELECT 1 FROM branches WHERE id = :id"), {"id": branch_id})
    ).first()
    if found is None or not branch_in_scope(access, key, branch_id):
        raise not_found("branch")


async def _rows(db: CurrentTenantDB, access: Access, branch_id: UUID, day: date) -> list[StaffRow]:
    """Who is on this branch's sheet for `day`: anyone recorded there that day, plus its
    active staff who had joined and have no record anywhere for it."""
    rows = await db.session.execute(
        text(
            "SELECT s.id AS staff_id, s.employee_no, s.name, s.designation,"
            " s.status = 'active' AS active, coalesce(s.user_id = :uid, false) AS is_self,"
            " CASE WHEN a.id IS NULL THEN s.shift_start ELSE a.shift_start END AS shift_start,"
            " CASE WHEN a.id IS NULL THEN s.shift_end ELSE a.shift_end END AS shift_end,"
            " a.status, a.check_in, a.check_out, a.note, a.late_minutes, a.version,"
            " coalesce(m.name, u.username) AS marked_by_name, a.marked_at"
            " FROM staff s LEFT JOIN staff_attendance a ON a.staff_id = s.id AND a.date = :d"
            " LEFT JOIN users u ON u.id = a.marked_by"
            " LEFT JOIN staff m ON m.user_id = a.marked_by"
            " WHERE coalesce(a.branch_id, s.branch_id) = :b AND (a.id IS NOT NULL"
            " OR (s.status = 'active' AND (s.joined_on IS NULL OR s.joined_on <= :d)))"
            " ORDER BY s.name, s.id"
        ),
        {"b": branch_id, "d": day, "uid": access.user_id},
    )
    return [StaffRow(**r._asdict(), worked_minutes=_worked(r.check_in, r.check_out)) for r in rows]


async def _session_start(db: CurrentTenantDB) -> date | None:
    """Past days can be changed from here on; None = no current session, so none can."""
    start: date | None = (
        await db.session.execute(text("SELECT starts_on FROM academic_sessions WHERE is_current"))
    ).scalar_one_or_none()
    return start


async def _sheet(
    db: CurrentTenantDB, access: Access, branch_id: UUID, day: date, today: date
) -> StaffSheet:
    open_day = day == today
    if not open_day and branch_in_scope(access, OFFICE, branch_id):
        starts_on = await _session_start(db)
        open_day = starts_on is not None and day >= starts_on
    return StaffSheet(
        branch_id=branch_id,
        date=day,
        today=today,
        editable=open_day and branch_in_scope(access, MANAGE, branch_id),
        reason_required=day < today,
        staff=await _rows(db, access, branch_id, day),
    )


@router.get("/sheet", operation_id="getStaffAttendanceSheet")
async def get_staff_sheet(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    branch_id: UUID,
    day: Annotated[date | None, Query(alias="date")] = None,
) -> StaffSheet:
    await _branch(db, access, VIEW, branch_id)
    today = await _today(db)
    day = day or today
    if day > today:
        raise HTTPException(status_code=422, detail="date is in the future")
    return await _sheet(db, access, branch_id, day, today)


async def _check_past(
    db: CurrentTenantDB, access: Access, body: StaffSheetSave, reason: str | None
) -> None:
    if not branch_in_scope(access, OFFICE, body.branch_id):
        raise HTTPException(status_code=403, detail="only today's attendance can be changed")
    starts_on = await _session_start(db)
    if starts_on is None:
        raise HTTPException(status_code=409, detail="no current academic session is set")
    if body.date < starts_on:
        raise HTTPException(status_code=422, detail="date is before the current session")
    if reason is None:
        raise HTTPException(status_code=422, detail="give a reason to change a past day")


def _check_text(*values: str | None) -> None:
    """PostgreSQL cannot store NUL, and its error would carry the text into the server log."""
    if any("\x00" in v for v in values if v):
        raise HTTPException(status_code=422, detail="note or reason has a NUL character")


@router.put(
    "/sheet",
    operation_id="saveStaffAttendanceSheet",
    dependencies=[guard(VIEW)],  # the answer is the sheet
)
async def save_staff_sheet(
    body: StaffSheetSave,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StaffSheet:
    """Save any of the sheet's staff. A record identical to the stored one is not rewritten;
    a different one is accepted only if its `version` is the stored one, else 409 and nothing
    of the request is saved."""
    await _branch(db, access, VIEW, body.branch_id)
    await _branch(db, access, MANAGE, body.branch_id)
    today = await _today(db)
    if body.date > today:
        raise HTTPException(status_code=422, detail="date is in the future")
    _check_text(body.reason, *(r.note for r in body.records))
    reason = (body.reason or "").strip() or None
    if body.date < today:
        await _check_past(db, access, body, reason)
    ids = [r.staff_id for r in body.records]
    if len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail="a staff member appears twice")
    # One save per branch at a time; the sheet is read after the lock.
    await db.session.execute(
        text("SELECT 1 FROM branches WHERE id = :id FOR NO KEY UPDATE"), {"id": body.branch_id}
    )
    on_sheet = {r.staff_id: r for r in await _rows(db, access, body.branch_id, body.date)}
    if set(ids) - set(on_sheet):
        raise HTTPException(status_code=422, detail="a staff member is not on this sheet")
    stale = HTTPException(
        status_code=409, detail="someone else changed these records; reload the sheet"
    )
    if reason is not None:  # the audit trigger copies it into audit_log
        await set_audit_reason(db.session, reason)
    for r in body.records:
        now = on_sheet[r.staff_id]
        if (now.status, now.check_in, now.check_out, now.note) == (
            r.status,
            r.check_in,
            r.check_out,
            r.note,
        ):
            continue
        if r.version != now.version:
            raise stale
        saved = await db.session.execute(
            text(
                "INSERT INTO staff_attendance (staff_id, branch_id, date, status, check_in,"
                " check_out, shift_start, shift_end, late_minutes, note, version, marked_by,"
                " marked_at, self_marked)"
                " VALUES (:staff_id, :branch, :day, :status, :check_in, :check_out,"
                " :shift_start, :shift_end, :late, :note, :version, :uid, now(),"
                " coalesce((SELECT user_id = :uid FROM staff WHERE id = :staff_id), false))"
                " ON CONFLICT (tenant_id, staff_id, date) DO UPDATE SET"
                "   status = excluded.status, check_in = excluded.check_in,"
                "   check_out = excluded.check_out, late_minutes = excluded.late_minutes,"
                "   note = excluded.note, version = excluded.version,"
                "   marked_by = excluded.marked_by, marked_at = excluded.marked_at,"
                # the same person editing their own mark again, after unlinking their login
                "   self_marked = excluded.self_marked OR (staff_attendance.self_marked"
                "     AND staff_attendance.marked_by = excluded.marked_by)"
                " WHERE staff_attendance.branch_id = excluded.branch_id"
                "   AND staff_attendance.version = excluded.version - 1"
                " RETURNING id"
            ),
            {
                "staff_id": r.staff_id,
                "branch": body.branch_id,
                "day": body.date,
                "status": r.status,
                "check_in": r.check_in,
                "check_out": r.check_out,
                "shift_start": now.shift_start,
                "shift_end": now.shift_end,
                "late": _late(r.status, r.check_in, now.shift_start),
                "note": r.note,
                "version": (now.version or 0) + 1,
                "uid": access.user_id,
            },
        )
        if saved.first() is None:  # marked meanwhile from another branch's sheet
            raise stale
    return await _sheet(db, access, body.branch_id, body.date, today)


def _month(month: str | None, today: date) -> tuple[str, date, date]:
    month = month or f"{today:%Y-%m}"
    first = date.fromisoformat(f"{month}-01")
    if first > today:
        raise HTTPException(status_code=422, detail="month is in the future")
    return month, first, (first + timedelta(days=31)).replace(day=1) - timedelta(days=1)


def _totals(days: list[tuple[str, int | None]], unmarked: int) -> StaffTotals:
    totals = StaffTotals(unmarked=unmarked)
    for status, late in days:
        setattr(totals, status, getattr(totals, status) + 1)
        totals.late_minutes += late or 0
    return totals


async def _report(
    db: CurrentTenantDB, branch_id: UUID, month: str, first: date, last: date, today: date
) -> StaffReport:
    """Counts only records made in this branch. Lists its active staff, plus anyone else with
    such a record in the month (moved, left)."""
    params = {"b": branch_id, "first": first, "last": last}
    rows = (
        await db.session.execute(
            text(
                "SELECT s.id AS staff_id, s.employee_no, s.name, s.designation,"
                " s.status = 'active' AS active, s.joined_on,"
                " s.status = 'active' AND s.branch_id = :b AS here,"
                " a.date, a.status, a.late_minutes,"
                " coalesce(m.name, u.username) AS marked_by_name,"
                " a.self_marked OR coalesce(a.marked_by = s.user_id, false) AS self_marked"
                " FROM staff s LEFT JOIN staff_attendance a ON a.staff_id = s.id"
                "   AND a.date BETWEEN :first AND :last AND a.branch_id = :b"
                " LEFT JOIN users u ON u.id = a.marked_by"
                " LEFT JOIN staff m ON m.user_id = a.marked_by"
                " WHERE a.id IS NOT NULL OR (s.status = 'active' AND s.branch_id = :b"
                "   AND (s.joined_on IS NULL OR s.joined_on <= :last))"
                " ORDER BY s.name, s.id, a.date"
            ),
            params,
        )
    ).all()
    elsewhere: dict[UUID, set[date]] = {}
    for r in await db.session.execute(
        text(
            "SELECT staff_id, date FROM staff_attendance"
            " WHERE date BETWEEN :first AND :last AND branch_id <> :b"
        ),
        params,
    ):
        elsewhere.setdefault(r.staff_id, set()).add(r.date)

    marked = sorted({r.date for r in rows if r.date is not None})
    people: dict[UUID, list[Any]] = {}
    for r in rows:
        people.setdefault(r.staff_id, []).append(r)
    members = []
    for staff_id, records in people.items():
        person = records[0]
        days = {
            r.date: StaffDay(
                status=r.status,
                late_minutes=r.late_minutes,
                marked_by_name=r.marked_by_name,
                self_marked=r.self_marked,
            )
            for r in records
            if r.date is not None
        }
        # Someone who left or moved away: we don't know when, so stop at their last record.
        until = last if person.here else max(days)
        unmarked = [
            d
            for d in marked
            if d <= until
            and (person.joined_on is None or d >= person.joined_on)
            and d not in days
            and d not in elsewhere.get(staff_id, ())
        ]
        members.append(
            ReportMember(
                staff_id=staff_id,
                employee_no=person.employee_no,
                name=person.name,
                designation=person.designation,
                active=person.active,
                days=days,
                unmarked_dates=unmarked,
                totals=_totals([(d.status, d.late_minutes) for d in days.values()], len(unmarked)),
            )
        )
    return StaffReport(
        branch_id=branch_id, month=month, today=today, marked_dates=marked, staff=members
    )


@router.get("/report", operation_id="getStaffAttendanceReport")
async def get_staff_report(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    branch_id: UUID,
    month: Month = None,
    only_absent_late: bool = False,
) -> StaffReport:
    """`only_absent_late` keeps the people with at least one A or L in the month; their days
    and totals stay complete."""
    await _branch(db, access, VIEW, branch_id)
    today = await _today(db)
    report = await _report(db, branch_id, *_month(month, today), today)
    if only_absent_late:
        report.staff = [s for s in report.staff if s.totals.A or s.totals.L]
    return report


@router.get("/report.csv", operation_id="downloadStaffAttendanceReport", response_class=CsvResponse)
async def download_staff_report(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    branch_id: UUID,
    month: Month = None,
    only_absent_late: bool = False,
) -> CsvResponse:
    report = await get_staff_report(db, access, branch_id, month, only_absent_late)
    header = (
        "Employee no,Name,Designation,Staff status,Present,Absent,Late,Leave,Half day,Unmarked,"
        "Late minutes,Days marked by self,Marked by"
    )
    rows: list[list[Cell]] = []
    for s in report.staff:
        t = s.totals
        rows.append(
            [
                s.employee_no,
                s.name,
                s.designation,
                "active" if s.active else "inactive",
                *(t.P, t.A, t.L, t.LV, t.HD, t.unmarked, t.late_minutes),
                sum(d.self_marked for d in s.days.values()),
                ", ".join(sorted({d.marked_by_name for d in s.days.values()})),
            ]
        )
    return csv_response(f"staff-attendance-{report.month}.csv", header.split(","), rows)


@router.get("/members/{staff_id}", operation_id="getStaffAttendanceMonth")
async def get_staff_month(
    staff_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    month: Month = None,
) -> MemberMonth:
    """One person's month: the records made in branches the caller may view. 404 when the
    person is in another branch and has none there that month."""
    person = (
        await db.session.execute(
            text(
                "SELECT id, employee_no, name, designation, status = 'active' AS active,"
                " branch_id FROM staff WHERE id = :id"
            ),
            {"id": staff_id},
        )
    ).first()
    if person is None:
        raise not_found("staff")
    today = await _today(db)
    month, first, last = _month(month, today)
    scope = access.allowed_branch_ids(VIEW)
    rows = (
        await db.session.execute(
            text(
                "SELECT a.date, a.branch_id, a.status, a.check_in, a.check_out,"
                " a.shift_start, a.shift_end, a.late_minutes, a.note, a.marked_at,"
                " coalesce(m.name, u.username) AS marked_by_name,"
                " a.self_marked OR coalesce(a.marked_by = s.user_id, false) AS self_marked"
                " FROM staff_attendance a JOIN staff s ON s.id = a.staff_id"
                " LEFT JOIN users u ON u.id = a.marked_by"
                " LEFT JOIN staff m ON m.user_id = a.marked_by"
                " WHERE a.staff_id = :id AND a.date BETWEEN :first AND :last"
                " AND (CAST(:scope AS uuid[]) IS NULL OR a.branch_id = ANY(:scope))"
                " ORDER BY a.date"
            ),
            {
                "id": staff_id,
                "first": first,
                "last": last,
                "scope": None if scope is None else sorted(scope),
            },
        )
    ).all()
    current = branch_in_scope(access, VIEW, person.branch_id)
    if not current and not rows:
        raise not_found("staff")
    unmarked: list[date] = []
    if current:  # the same days the branch report counts
        report = await _report(db, person.branch_id, month, first, last, today)
        member = next((s for s in report.staff if s.staff_id == staff_id), None)
        if member is not None:
            unmarked = member.unmarked_dates
    return MemberMonth(
        staff_id=person.id,
        employee_no=person.employee_no,
        name=person.name,
        designation=person.designation,
        active=person.active,
        month=month,
        today=today,
        days=[
            MemberDay(**r._asdict(), worked_minutes=_worked(r.check_in, r.check_out)) for r in rows
        ],
        unmarked_dates=unmarked,
        totals=_totals([(r.status, r.late_minutes) for r in rows], len(unmarked)),
    )
