"""The office's view of the attendance alerts and the school's undo window. A teacher sees
their own sections only, by the same rule as the attendance sheets."""

from collections import Counter
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core import push
from app.core.flags import require_flag
from app.core.parents import FLAG as PARENT_FLAG
from app.core.rbac import Access, guard
from app.core.tenancy import CurrentTenantDB
from app.modules.attendance.alerts import DEFAULT_UNDO_MINUTES, FLAG
from app.modules.attendance.records import section_ids

router = APIRouter(
    dependencies=[Depends(require_flag(FLAG)), Depends(require_flag(PARENT_FLAG))],
)

Problem = Literal["failed", "no_login", "no_phone"]
Day = date  # for the field named `date`, which would shadow the type


class MessageCounts(BaseModel):
    waiting: int
    sent: int
    failed: int
    expired: int  # not sent before the day ended


class ChildProblem(BaseModel):
    student_id: UUID
    admission_no: str
    name: str
    class_name: str
    section_name: str
    problem: Problem


class AlertDay(BaseModel):
    date: Day
    today: Day
    sending_configured: bool
    messages: MessageCounts  # one per child and parent
    children_failed: int
    children_no_login: int  # no linked parent has an active login
    children_no_phone: int  # a parent can sign in, but no phone is turned on
    items: list[ChildProblem]
    total: int
    page: int
    page_size: int


class SchoolAlertSettings(BaseModel):
    undo_minutes: int = Field(ge=0, le=30)


# Both queries take the day's marked children in the sections the caller may see.
_COUNTS = text(
    "SELECT al.state, count(*) AS n FROM attendance_alerts al WHERE al.date = :d"
    " AND al.student_id IN (SELECT e.student_id FROM student_attendance a"
    "   JOIN enrollments e ON e.id = a.enrollment_id"
    "   WHERE a.date = :d AND a.section_id = ANY(:sections))"
    " GROUP BY al.state"
)

# The children whose parents were not reached. Reachability is as it is now.
_PROBLEMS = text("""
WITH kids AS MATERIALIZED (
  SELECT st.id AS student_id, st.admission_no,
    trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS name,
    c.name AS class_name, sec.name AS section_name, c.level_order, a.status
  FROM student_attendance a
  JOIN enrollments e ON e.id = a.enrollment_id
  JOIN students st ON st.id = e.student_id
  JOIN sections sec ON sec.id = a.section_id
  JOIN classes c ON c.id = sec.class_id
  WHERE a.date = :d AND a.section_id = ANY(:sections)
), reach AS (
  SELECT k.student_id, count(p.id) > 0 AS phone
  FROM kids k
  JOIN student_guardians sg ON sg.student_id = k.student_id
  JOIN guardians g ON g.id = sg.guardian_id
  JOIN users u ON u.id = g.user_id AND u.status = 'active'
    AND NOT coalesce(u.temp_password_expires_at <= now(), false)
  LEFT JOIN push_subscriptions p ON p.user_id = u.id AND p.token_version = u.token_version
  GROUP BY k.student_id
), bad AS (
  SELECT DISTINCT student_id FROM attendance_alerts WHERE date = :d AND state = 'failed'
), problems AS (
  SELECT k.*, CASE
    WHEN b.student_id IS NOT NULL THEN 'failed'
    WHEN k.status = 'LV' THEN NULL
    WHEN r.student_id IS NULL THEN 'no_login'
    WHEN NOT r.phone THEN 'no_phone' END AS problem
  FROM kids k
  LEFT JOIN reach r ON r.student_id = k.student_id
  LEFT JOIN bad b ON b.student_id = k.student_id
)
SELECT student_id, admission_no, name, class_name, section_name, problem FROM problems
WHERE problem IS NOT NULL
ORDER BY problem, level_order, class_name, section_name, name, student_id
""")


@router.get("/alerts", operation_id="getAttendanceAlerts")
async def get_attendance_alerts(
    db: CurrentTenantDB,
    access: Annotated[Access, guard("attendance.view")],
    day: Annotated[date | None, Query(alias="date")] = None,
    page: Annotated[int, Query(ge=1, le=10000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> AlertDay:
    """How the day's alerts went, and the children whose parents were not reached."""
    s = db.session
    today: date = (
        await s.execute(text("SELECT (now() AT TIME ZONE timezone)::date FROM tenants"))
    ).scalar_one()
    day = day or today
    params = {"d": day, "sections": await section_ids(db, access, "attendance.view")}
    by_state: dict[str, int] = {r.state: r.n for r in await s.execute(_COUNTS, params)}
    waiting = by_state.get("pending", 0)
    # one row per child, at most the school's size; the answer is one page of it
    rows = (await s.execute(_PROBLEMS, params)).all()
    children = Counter(r.problem for r in rows)
    start = (page - 1) * page_size
    return AlertDay(
        date=day,
        today=today,
        sending_configured=push.public_key() is not None,
        messages=MessageCounts(
            waiting=waiting if day >= today else 0,
            sent=by_state.get("sent", 0),
            failed=by_state.get("failed", 0),
            expired=by_state.get("expired", 0) + (waiting if day < today else 0),
        ),
        children_failed=children.get("failed", 0),
        children_no_login=children.get("no_login", 0),
        children_no_phone=children.get("no_phone", 0),
        items=[ChildProblem(**r._asdict()) for r in rows[start : start + page_size]],
        total=len(rows),
        page=page,
        page_size=page_size,
    )


@router.get("/alerts/settings", operation_id="getAttendanceAlertSettings")
async def get_attendance_alert_settings(
    db: CurrentTenantDB, _: Annotated[Access, guard("attendance.view")]
) -> SchoolAlertSettings:
    minutes = (
        await db.session.execute(text("SELECT undo_minutes FROM attendance_settings"))
    ).scalar_one_or_none()
    return SchoolAlertSettings(undo_minutes=DEFAULT_UNDO_MINUTES if minutes is None else minutes)


@router.put("/alerts/settings", operation_id="setAttendanceAlertSettings")
async def set_attendance_alert_settings(
    body: SchoolAlertSettings,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("settings.manage")],
) -> SchoolAlertSettings:
    """The undo window. It applies to saves made from now on."""
    await db.session.execute(
        text(
            "INSERT INTO attendance_settings (undo_minutes) VALUES (:m)"
            " ON CONFLICT (tenant_id) DO UPDATE SET undo_minutes = excluded.undo_minutes"
        ),
        {"m": body.undo_minutes},
    )
    return body
