"""Daily student attendance (permissions attendance.view / attendance.manage).

Who sees which section: its class teacher (the caller's linked, active staff record), plus
anyone holding `academics.manage` in the section's branch ("office"), who may use every section
there. Any other section answers 404. Teachers save only today; office callers may also correct
past days of the current session. "Today" is the school's timezone. A student without a row is
unmarked, never absent.

A mark keeps the section it was made in (RULES R7.5). On a given date a student belongs to the
section of their mark, or, while unmarked, to the section they are enrolled in now. So after a
move the old section keeps (and may correct) its marks, and the new section does not list a
student the old one already marked that day.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.flags import enabled_flags
from app.core.locks import SHORT_LOCK_WAIT
from app.core.parents import FLAG as PARENT_FLAG
from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.attendance import alerts

VIEW = "attendance.view"
MANAGE = "attendance.manage"
OFFICE = "academics.manage"
LEAVE_FLAG = "leave_requests"

router = APIRouter(
    tags=["attendance"],
    responses={
        403: {"model": ApiError, "description": "Permission denied, module off, or past day"},
        404: {"model": ApiError, "description": "Section not found (or not one you may use)"},
        409: {
            "model": ApiError,
            "description": "No current academic session, or (save) a student was already"
            " marked that day in their previous section",
        },
    },
)

Day = date  # for fields named `date`, which would shadow the type
Status = Literal["P", "A", "L", "LV", "HD"]


class Counts(BaseModel):
    P: int = 0
    A: int = 0
    L: int = 0
    LV: int = 0
    HD: int = 0


class SectionDay(BaseModel):
    section_id: UUID
    class_id: UUID
    class_name: str
    section_name: str
    branch_id: UUID
    is_class_teacher: bool
    editable: bool  # may the caller save this section for this date?
    student_count: int
    marked: bool  # at least one student has a status
    unmarked: int
    counts: Counts


class DayView(BaseModel):
    date: Day
    today: Day
    sections: list[SectionDay]


class SheetStudent(BaseModel):
    enrollment_id: UUID
    student_id: UUID
    roll_no: int | None
    name: str
    status: Status | None  # None = not marked
    # A leave request covering this day, to pre-select or hint; it never sets `status`.
    leave: Literal["approved", "pending"] | None = None


class Sheet(BaseModel):
    section_id: UUID
    class_name: str
    section_name: str
    date: Day
    today: Day
    editable: bool
    marked: bool
    students: list[SheetStudent]


class Record(BaseModel):
    enrollment_id: UUID
    status: Status


class SheetSave(BaseModel):
    date: Day
    records: list[Record] = Field(max_length=1000)


class ReportStudent(BaseModel):
    enrollment_id: UUID
    student_id: UUID
    roll_no: int | None
    name: str
    days: dict[date, Status]  # only marked days
    totals: Counts


class Report(BaseModel):
    section_id: UUID
    class_name: str
    section_name: str
    month: str
    today: date
    marked_dates: list[date]  # days on which anyone in this list has a status
    students: list[ReportStudent]


@dataclass(frozen=True)
class _Term:
    session_id: UUID
    starts_on: date
    ends_on: date
    today: date


@dataclass(frozen=True)
class _Section:
    section_id: UUID
    class_id: UUID
    class_name: str
    section_name: str
    branch_id: UUID
    is_class_teacher: bool
    office: bool

    def editable(self, access: Access, day: date, today: date) -> bool:
        if not branch_in_scope(access, MANAGE, self.branch_id):
            return False
        return day == today or (self.office and day < today)


async def school_today(db: CurrentTenantDB) -> date:
    today: date = (
        await db.session.execute(text("SELECT (now() AT TIME ZONE timezone)::date FROM tenants"))
    ).scalar_one()
    return today


def add_mark(days: dict[date, Status], totals: Counts, day: date, status: Status) -> None:
    """One mark of one student: the office report and the parent's month count the same way."""
    days[day] = status
    setattr(totals, status, getattr(totals, status) + 1)


async def current_term(db: CurrentTenantDB) -> _Term:
    today = await school_today(db)
    row = (
        await db.session.execute(
            text("SELECT id, starts_on, ends_on FROM academic_sessions WHERE is_current")
        )
    ).first()
    if row is None:
        raise HTTPException(status_code=409, detail="no current academic session is set")
    return _Term(row.id, row.starts_on, row.ends_on, today)


def _check_date(term: _Term, day: date) -> None:
    if day > term.today:
        raise HTTPException(status_code=422, detail="date is in the future")
    if not term.starts_on <= day <= term.ends_on:
        raise HTTPException(status_code=422, detail="date is outside the current session")


async def _sections(
    db: CurrentTenantDB,
    access: Access,
    key: str,
    *,
    branch_id: UUID | None = None,
    section_id: UUID | None = None,
) -> list[_Section]:
    """Sections the caller may use with permission `key`."""
    scope = access.allowed_branch_ids(key)
    office = access.allowed_branch_ids(OFFICE)  # None = all branches, empty = none
    rows = await db.session.execute(
        text(
            "SELECT sec.id AS section_id, c.id AS class_id, c.name AS class_name,"
            " sec.name AS section_name, c.branch_id, t.ok AS is_class_teacher"
            " FROM sections sec JOIN classes c ON c.id = sec.class_id"
            " CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM staff s"
            "   WHERE s.id = sec.class_teacher_id AND s.user_id = :uid"
            "   AND s.status = 'active' AND s.branch_id = c.branch_id) AS ok) t"
            " WHERE (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
            " AND (t.ok OR CAST(:office AS uuid[]) IS NULL OR c.branch_id = ANY(:office))"
            " AND (CAST(:bid AS uuid) IS NULL OR c.branch_id = :bid)"
            " AND (CAST(:sec AS uuid) IS NULL OR sec.id = :sec)"
            " ORDER BY c.level_order, c.name, sec.name, sec.id"
        ),
        {
            "uid": access.user_id,
            "scope": None if scope is None else sorted(scope),
            "office": None if office is None else sorted(office),
            "bid": branch_id,
            "sec": section_id,
        },
    )
    return [_Section(**r._asdict(), office=office is None or r.branch_id in office) for r in rows]


async def section_ids(db: CurrentTenantDB, access: Access, key: str) -> list[UUID]:
    """The sections the caller may use with `key`: the one rule for what a teacher sees."""
    return [s.section_id for s in await _sections(db, access, key)]


async def _section(db: CurrentTenantDB, access: Access, key: str, section_id: UUID) -> _Section:
    found = await _sections(db, access, key, section_id=section_id)
    if not found:
        raise not_found("section")
    return found[0]


async def _students(
    db: CurrentTenantDB, term: _Term, section_id: UUID, day: date
) -> list[SheetStudent]:
    """Enrolled, active students who belong to the section on `day`, with their status."""
    rows = await db.session.execute(
        text(
            "SELECT e.id AS enrollment_id, st.id AS student_id, e.roll_no,"
            " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS name, a.status"
            " FROM enrollments e JOIN students st ON st.id = e.student_id"
            " LEFT JOIN student_attendance a ON a.enrollment_id = e.id AND a.date = :d"
            " WHERE e.session_id = :s AND coalesce(a.section_id, e.section_id) = :sec"
            " AND e.status = 'enrolled' AND st.status = 'active'"
            " ORDER BY e.roll_no NULLS LAST, name, e.id"
        ),
        {"s": term.session_id, "sec": section_id, "d": day},
    )
    return [SheetStudent(**r._asdict()) for r in rows]


async def _add_leave(
    db: CurrentTenantDB,
    access: Access,
    term: _Term,
    section_id: UUID,
    students: list[SheetStudent],
    day: date,
) -> None:
    """Requests that ended before `day` are outside the index range, however many there are.
    A waiting one is shown only to who may see it now: the child's current section decides."""
    if not {LEAVE_FLAG, PARENT_FLAG} <= set(await enabled_flags(db.session)):
        return
    rows = await db.session.execute(
        text(
            "SELECT r.student_id, r.status, e.section_id FROM student_leave_requests r"
            " JOIN enrollments e ON e.student_id = r.student_id AND e.session_id = :session"
            " WHERE r.student_id = ANY(:ids) AND r.status IN ('pending', 'approved')"
            " AND r.to_date >= :d AND r.from_date <= :d"
        ),
        {"ids": [s.student_id for s in students], "d": day, "session": term.session_id},
    )
    found = rows.all()
    visible = {section_id}
    if any(r.status == "pending" and r.section_id != section_id for r in found):
        visible.update(await section_ids(db, access, VIEW))  # someone moved after being marked
    leave = {
        r.student_id: r.status for r in found if r.status == "approved" or r.section_id in visible
    }
    for student in students:
        student.leave = leave.get(student.student_id)


async def _check_not_marked_elsewhere(
    db: CurrentTenantDB, term: _Term, section_id: UUID, day: date, ids: list[UUID]
) -> None:
    """409 if a student now in this section already has a mark for `day` from another one."""
    moved = await db.session.execute(
        text(
            "SELECT 1 FROM student_attendance a JOIN enrollments e ON e.id = a.enrollment_id"
            " WHERE a.date = :d AND a.enrollment_id = ANY(:ids) AND a.section_id <> :sec"
            " AND e.section_id = :sec AND e.session_id = :s LIMIT 1"
        ),
        {"s": term.session_id, "sec": section_id, "d": day, "ids": ids},
    )
    if moved.first():
        raise HTTPException(
            status_code=409,
            detail="a student was already marked for this day in their previous section;"
            " reload the sheet",
        )


async def _sheet(
    db: CurrentTenantDB, access: Access, term: _Term, section: _Section, day: date
) -> Sheet:
    students = await _students(db, term, section.section_id, day)
    await _add_leave(db, access, term, section.section_id, students, day)
    return Sheet(
        section_id=section.section_id,
        class_name=section.class_name,
        section_name=section.section_name,
        date=day,
        today=term.today,
        editable=section.editable(access, day, term.today),
        marked=any(s.status for s in students),
        students=students,
    )


@router.get("/sections", operation_id="listAttendanceSections")
async def list_attendance_sections(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    day: Annotated[date | None, Query(alias="date")] = None,
    branch_id: UUID | None = None,
) -> DayView:
    """A teacher gets their class sections, office staff every section in their branches."""
    term = await current_term(db)
    day = day or term.today
    _check_date(term, day)
    sections = await _sections(db, access, VIEW, branch_id=branch_id)
    rows = await db.session.execute(
        text(
            "SELECT coalesce(a.section_id, e.section_id) AS section_id, a.status, count(*) AS n"
            " FROM enrollments e"
            " JOIN students st ON st.id = e.student_id AND st.status = 'active'"
            " LEFT JOIN student_attendance a ON a.enrollment_id = e.id AND a.date = :d"
            " WHERE e.session_id = :s AND e.status = 'enrolled'"
            " AND coalesce(a.section_id, e.section_id) = ANY(:ids)"
            " GROUP BY 1, 2"
        ),
        {"s": term.session_id, "d": day, "ids": [s.section_id for s in sections]},
    )
    tally: dict[UUID, dict[str | None, int]] = {}
    for r in rows:
        tally.setdefault(r.section_id, {})[r.status] = r.n
    out = []
    for s in sections:
        by_status = tally.get(s.section_id, {})
        total = sum(by_status.values())
        unmarked = by_status.get(None, 0)
        out.append(
            SectionDay(
                section_id=s.section_id,
                class_id=s.class_id,
                class_name=s.class_name,
                section_name=s.section_name,
                branch_id=s.branch_id,
                is_class_teacher=s.is_class_teacher,
                editable=s.editable(access, day, term.today),
                student_count=total,
                marked=total > unmarked,
                unmarked=unmarked,
                counts=Counts(**{k: v for k, v in by_status.items() if k is not None}),
            )
        )
    return DayView(date=day, today=term.today, sections=out)


@router.get("/sections/{section_id}", operation_id="getAttendanceSheet")
async def get_attendance_sheet(
    section_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    day: Annotated[date | None, Query(alias="date")] = None,
) -> Sheet:
    section = await _section(db, access, VIEW, section_id)
    term = await current_term(db)
    day = day or term.today
    _check_date(term, day)
    return await _sheet(db, access, term, section, day)


@router.put(
    "/sections/{section_id}", operation_id="saveAttendanceSheet", dependencies=[SHORT_LOCK_WAIT]
)
async def save_attendance_sheet(
    section_id: UUID,
    body: SheetSave,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> Sheet:
    """Save the whole sheet (one status per enrolled student). Safe to repeat: unchanged
    rows are not rewritten, so they keep their marked_by and add no audit entry."""
    section = await _section(db, access, MANAGE, section_id)
    term = await current_term(db)
    _check_date(term, body.date)
    if not section.editable(access, body.date, term.today):
        raise HTTPException(status_code=403, detail="only today's attendance can be changed")
    # One save per section at a time, so two sheets never interleave.
    await db.session.execute(
        text("SELECT 1 FROM sections WHERE id = :id FOR NO KEY UPDATE"), {"id": section_id}
    )
    ids = [r.enrollment_id for r in body.records]
    if len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail="a student appears twice")
    await _check_not_marked_elsewhere(db, term, section_id, body.date, ids)
    enrolled = {s.enrollment_id for s in await _students(db, term, section_id, body.date)}
    if set(ids) - enrolled:
        raise HTTPException(status_code=422, detail="a student is not in this section")
    if enrolled - set(ids):
        raise HTTPException(status_code=422, detail="every student needs a status")
    saved = await db.session.execute(
        text(
            "INSERT INTO student_attendance"
            " (enrollment_id, section_id, date, status, marked_by, marked_at)"
            " SELECT r.enrollment_id, :sec, :d, r.status, :uid, now()"
            " FROM unnest(CAST(:ids AS uuid[]), CAST(:statuses AS text[]))"
            "   AS r(enrollment_id, status)"
            " ON CONFLICT (tenant_id, enrollment_id, date) DO UPDATE SET"
            "   status = excluded.status, source = excluded.source,"
            "   marked_by = excluded.marked_by, marked_at = excluded.marked_at"
            " WHERE student_attendance.section_id = excluded.section_id"
            "   AND student_attendance.status <> excluded.status"
            " RETURNING enrollment_id"
        ),
        {
            "d": body.date,
            "sec": section_id,
            "uid": access.user_id,
            "ids": ids,
            "statuses": [r.status for r in body.records],
        },
    )
    changed = list(saved.scalars())
    # The student may have moved and been marked by another section during this save; the
    # insert skipped them, so refuse the sheet instead of reporting it as saved.
    skipped = await db.session.execute(
        text(
            "SELECT 1 FROM student_attendance"
            " WHERE date = :d AND enrollment_id = ANY(:ids) AND section_id <> :sec LIMIT 1"
        ),
        {"d": body.date, "ids": ids, "sec": section_id},
    )
    if skipped.first():
        raise HTTPException(status_code=409, detail="a student is not in this section")
    if body.date == term.today:  # corrections of past days tell nobody
        await alerts.queue(db, body.date, changed)
    return await _sheet(db, access, term, section, body.date)


@router.get("/sections/{section_id}/report", operation_id="getAttendanceReport")
async def get_attendance_report(
    section_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    month: Annotated[str | None, Query(pattern=r"^[1-9]\d{3}-(0[1-9]|1[0-2])$")] = None,
) -> Report:
    """Per student: status by day and totals, counting only marks made in this section. Lists
    its current students, plus anyone else with such a mark that month (moved out, left)."""
    section = await _section(db, access, VIEW, section_id)
    term = await current_term(db)
    month = month or f"{term.today:%Y-%m}"
    first = date.fromisoformat(f"{month}-01")
    if first > term.today:
        raise HTTPException(status_code=422, detail="month is in the future")
    last = (first + timedelta(days=31)).replace(day=1) - timedelta(days=1)
    rows = await db.session.execute(
        text(
            "SELECT e.id AS enrollment_id, st.id AS student_id, e.roll_no,"
            " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS name, a.date, a.status"
            " FROM enrollments e JOIN students st ON st.id = e.student_id"
            " LEFT JOIN student_attendance a ON a.enrollment_id = e.id"
            "   AND a.date BETWEEN :first AND :last AND a.section_id = :sec"
            " WHERE e.session_id = :s AND (a.id IS NOT NULL OR (e.section_id = :sec"
            "   AND e.status = 'enrolled' AND st.status = 'active'))"
            " ORDER BY e.roll_no NULLS LAST, name, e.id, a.date"
        ),
        {"s": term.session_id, "sec": section_id, "first": first, "last": last},
    )
    students: dict[UUID, ReportStudent] = {}
    marked: set[date] = set()
    for r in rows:
        student = students.get(r.enrollment_id)
        if student is None:
            student = students[r.enrollment_id] = ReportStudent(
                enrollment_id=r.enrollment_id,
                student_id=r.student_id,
                roll_no=r.roll_no,
                name=r.name,
                days={},
                totals=Counts(),
            )
        if r.status is not None:
            add_mark(student.days, student.totals, r.date, r.status)
            marked.add(r.date)
    return Report(
        section_id=section.section_id,
        class_name=section.class_name,
        section_name=section.section_name,
        month=month,
        today=term.today,
        marked_dates=sorted(marked),
        students=list(students.values()),
    )
