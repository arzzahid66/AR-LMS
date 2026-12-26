"""The parent's view of a child's attendance (read only; app.core.parents decides whose).

Current session only. The marks are the ones the office monthly report counts; a child who
changed section sees the marks of both. A day without a mark is left out, never "absent".
"""

from datetime import date, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import text

from app.core.parents import MyChild, no_store
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.attendance.records import Counts, Status, add_mark, current_term, school_today

router = APIRouter(
    tags=["parent"],
    dependencies=[Depends(no_store)],
    responses={
        403: {"model": ApiError, "description": "Not a parent, or off"},
        404: {"model": ApiError, "description": "Not your child"},
    },
)


class ParentToday(BaseModel):
    date: date
    status: Status | None  # None = not marked (yet)


class ParentMonth(BaseModel):
    month: str
    first_month: str  # the months that can be asked for: first_month .. last_month
    last_month: str
    today: date
    days: dict[date, Status]  # only marked days
    totals: Counts


@router.get("/children/{student_id}/attendance/today", operation_id="getMyChildAttendanceToday")
async def get_my_child_attendance_today(student_id: MyChild, db: CurrentTenantDB) -> ParentToday:
    today = await school_today(db)
    status = (
        await db.session.execute(
            text(
                "SELECT a.status FROM student_attendance a"
                " JOIN enrollments e ON e.id = a.enrollment_id"
                " JOIN academic_sessions cur ON cur.id = e.session_id AND cur.is_current"
                " WHERE e.student_id = :s AND a.date = :d"
            ),
            {"s": student_id, "d": today},
        )
    ).scalar_one_or_none()
    return ParentToday(date=today, status=status)


@router.get(
    "/children/{student_id}/attendance",
    operation_id="getMyChildAttendance",
    responses={409: {"model": ApiError, "description": "No current academic session"}},
)
async def get_my_child_attendance(
    student_id: MyChild,
    db: CurrentTenantDB,
    month: Annotated[str | None, Query(pattern=r"^[1-9]\d{3}-(0[1-9]|1[0-2])$")] = None,
) -> ParentMonth:
    term = await current_term(db)
    first_month = f"{term.starts_on:%Y-%m}"
    # today's month, kept inside the session
    last_month = f"{max(term.starts_on, min(term.today, term.ends_on)):%Y-%m}"
    month = month or last_month
    if not first_month <= month <= last_month:
        raise HTTPException(status_code=422, detail="month is outside the current session so far")
    first = date.fromisoformat(f"{month}-01")
    last = (first + timedelta(days=31)).replace(day=1) - timedelta(days=1)
    rows = await db.session.execute(
        text(
            "SELECT a.date, a.status FROM student_attendance a"
            " JOIN enrollments e ON e.id = a.enrollment_id"
            " WHERE e.student_id = :s AND e.session_id = :session"
            " AND a.date BETWEEN :first AND :last ORDER BY a.date"
        ),
        {"s": student_id, "session": term.session_id, "first": first, "last": last},
    )
    days: dict[date, Status] = {}
    totals = Counts()
    for r in rows:
        add_mark(days, totals, r.date, r.status)
    return ParentMonth(
        month=month,
        first_month=first_month,
        last_month=last_month,
        today=term.today,
        days=days,
        totals=totals,
    )
