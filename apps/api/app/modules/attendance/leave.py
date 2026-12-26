"""Leave requests for students: a linked parent asks, the school decides (flag
`leave_requests`, with the parent portal's flag).

A request belongs to the child, not to a section: whoever may use the section the child is in
now (current session) sees and decides it; a child not in the current session is the branch
office's, read only. A decision never touches attendance: the sheet only shows it
(records.py). Writes about one child take turns, and the database also refuses overlapping
requests. Reason and note are private: they are in these responses only, never in logs.
"""

from datetime import date, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import AfterValidator, BaseModel, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.core.flags import require_flag
from app.core.identity import cnic_key, phone_key
from app.core.locks import SHORT_LOCK_WAIT
from app.core.parents import FLAG as PARENT_FLAG
from app.core.parents import MyChild, no_store, require_child
from app.core.rbac import DENIED, Access, guard, load_access, not_found, require_parent
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.attendance.records import (
    LEAVE_FLAG,
    MANAGE,
    OFFICE,
    VIEW,
    current_term,
    school_today,
    section_ids,
)

DAYS_BACK = 3
DAYS_AHEAD = 60
MAX_DAYS = 30
MAX_WAITING = 5  # per child
MAX_PER_DAY = 10  # new requests of one parent login


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Reason = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=3, max_length=500),
    AfterValidator(_no_nul),
]
Note = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=500),
    AfterValidator(_no_nul),
]
LeaveStatus = Literal["pending", "approved", "rejected", "withdrawn"]


class LeaveAsk(BaseModel):
    from_date: date
    to_date: date
    reason: Reason


class MyLeaveRequest(BaseModel):
    id: UUID
    from_date: date
    to_date: date
    days: int
    reason: str
    status: LeaveStatus
    note: str | None  # the school's reason for a rejection
    asked_at: datetime
    decided_at: datetime | None  # approved or rejected
    can_withdraw: bool


class MyLeaveRequests(BaseModel):
    today: date
    can_request: bool  # an active child enrolled in the current session
    earliest: date | None  # the days that can be asked for; null when can_request is false
    latest: date | None
    max_days: int
    items: list[MyLeaveRequest]  # newest first
    total: int
    page: int
    page_size: int


class LeaveRequest(BaseModel):
    id: UUID
    student_id: UUID
    admission_no: str
    name: str
    class_name: str | None  # null: not in the current session
    section_name: str | None
    from_date: date
    to_date: date
    days: int
    reason: str
    status: LeaveStatus
    note: str | None
    asked_at: datetime
    decided_at: datetime | None
    version: int  # send it back with a decision
    own_child: bool  # the caller is a guardian: they may not decide it
    can_decide: bool


class LeaveRequests(BaseModel):
    today: date
    waiting: int  # requests that can still be decided, whatever the filter
    items: list[LeaveRequest]  # waiting first (oldest first), then newest first
    total: int
    page: int
    page_size: int


class LeaveDecision(BaseModel):
    decision: Literal["approved", "rejected"]
    note: Note | None = None  # required to reject; ignored when approving
    version: int = Field(ge=1, le=2**31 - 1)


Page = Annotated[int, Query(ge=1, le=10000)]
_OVERLAP = "these days overlap another waiting or approved request for this child"
_CHANGED = "this request was changed by someone else; reload it"


async def _lock(db: CurrentTenantDB, key: str) -> None:
    """Held until the request's transaction ends."""
    await db.session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": key}
    )


async def _write(db: CurrentTenantDB, sql: str, params: dict[str, Any]) -> UUID | None:
    try:
        result = await db.session.execute(text(sql), params)
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) != "23P01":  # exclusion_violation
            raise
        raise HTTPException(status_code=409, detail=_OVERLAP) from None
    row_id: UUID | None = result.scalar_one_or_none()
    return row_id


def _days(first: date, last: date) -> int:
    return (last - first).days + 1


# ---- The parent ----

parent_router = APIRouter(dependencies=[Depends(require_flag(LEAVE_FLAG))])

_ENROLLED = text(
    "SELECT 1 FROM students st JOIN enrollments e ON e.student_id = st.id"
    " JOIN academic_sessions s ON s.id = e.session_id AND s.is_current"
    " WHERE st.id = :s AND st.status = 'active' AND e.status = 'enrolled'"
)


async def _still_mine(db: CurrentTenantDB, student_id: UUID) -> None:
    """The guardian link again, after waiting for a lock: it may be gone by now."""
    await require_child(student_id, db, await require_parent(db))


async def _window(db: CurrentTenantDB, student_id: UUID, today: date) -> tuple[date, date] | None:
    """The days this child can ask for now, or None."""
    if (await db.session.execute(_ENROLLED, {"s": student_id})).first() is None:
        return None
    term = (
        await db.session.execute(
            text("SELECT starts_on, ends_on FROM academic_sessions WHERE is_current")
        )
    ).one()
    first = max(term.starts_on, today - timedelta(days=DAYS_BACK))
    last = min(term.ends_on, today + timedelta(days=DAYS_AHEAD))
    return (first, last) if first <= last else None


def _mine(r: Any, today: date, live: bool) -> MyLeaveRequest:
    return MyLeaveRequest(
        id=r.id,
        from_date=r.from_date,
        to_date=r.to_date,
        days=_days(r.from_date, r.to_date),
        reason=r.reason,
        status=r.status,
        note=r.note,
        asked_at=r.created_at,
        decided_at=r.updated_at if r.status in ("approved", "rejected") else None,
        can_withdraw=live
        and (r.status == "pending" or (r.status == "approved" and today <= r.from_date)),
    )


_MINE = (
    "SELECT id, from_date, to_date, reason, status, note, created_at, updated_at"
    " FROM student_leave_requests WHERE student_id = :s"
)


async def _my_request(
    db: CurrentTenantDB, student_id: UUID, request_id: UUID
) -> MyLeaveRequest | None:
    row = (
        await db.session.execute(text(_MINE + " AND id = :id"), {"s": student_id, "id": request_id})
    ).first()
    if row is None:
        return None
    today = await school_today(db)
    live = (await db.session.execute(_ENROLLED, {"s": student_id})).first() is not None
    return _mine(row, today, live)


async def _written(
    db: CurrentTenantDB, student_id: UUID, request_id: UUID | None
) -> MyLeaveRequest:
    row = await _my_request(db, student_id, request_id) if request_id else None
    if row is None:  # unreachable: it was just written
        raise not_found("leave request")
    return row


@parent_router.get("/children/{student_id}/leave-requests", operation_id="listMyChildLeaveRequests")
async def list_my_child_leave_requests(
    student_id: MyChild,
    db: CurrentTenantDB,
    page: Page = 1,
    page_size: Annotated[int, Query(ge=1, le=50)] = 20,
) -> MyLeaveRequests:
    """Every guardian's requests for this child."""
    today = await school_today(db)
    window = await _window(db, student_id, today)
    total: int = (
        await db.session.execute(
            text("SELECT count(*) FROM student_leave_requests WHERE student_id = :s"),
            {"s": student_id},
        )
    ).scalar_one()
    rows = await db.session.execute(
        text(_MINE + " ORDER BY created_at DESC, id DESC LIMIT :n OFFSET :o"),
        {"s": student_id, "n": page_size, "o": (page - 1) * page_size},
    )
    live = (await db.session.execute(_ENROLLED, {"s": student_id})).first() is not None
    return MyLeaveRequests(
        today=today,
        can_request=window is not None,
        earliest=window[0] if window else None,
        latest=window[1] if window else None,
        max_days=MAX_DAYS,
        items=[_mine(r, today, live) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@parent_router.post(
    "/children/{student_id}/leave-requests",
    operation_id="createMyChildLeaveRequest",
    status_code=201,
    dependencies=[SHORT_LOCK_WAIT],
    responses={
        409: {
            "model": ApiError,
            "description": "Overlaps a request, too many waiting, or the child is not enrolled",
        },
        429: {"model": ApiError, "description": "Daily limit of this login reached"},
    },
)
async def create_my_child_leave_request(
    student_id: MyChild, body: LeaveAsk, db: CurrentTenantDB
) -> MyLeaveRequest:
    # the child first, then the login: always this order, so no two requests can deadlock
    await _lock(db, f"leave:{student_id}")
    await _lock(db, f"leave-by:{db.user_id}")
    await _still_mine(db, student_id)
    today = await school_today(db)
    window = await _window(db, student_id, today)
    if window is None:
        raise HTTPException(status_code=409, detail="leave cannot be asked for this child now")
    if body.to_date < body.from_date:
        raise HTTPException(status_code=422, detail="the last day is before the first day")
    if body.from_date < window[0] or body.to_date > window[1]:
        raise HTTPException(
            status_code=422,
            detail=f"choose days from {window[0].isoformat()} to {window[1].isoformat()}",
        )
    if _days(body.from_date, body.to_date) > MAX_DAYS:
        raise HTTPException(status_code=422, detail=f"at most {MAX_DAYS} days at a time")
    counts = (
        await db.session.execute(
            text(
                "SELECT"
                " (SELECT count(*) FROM student_leave_requests"
                "   WHERE student_id = :s AND status = 'pending') AS waiting,"
                " (SELECT count(*) FROM student_leave_requests r, tenants t"
                "   WHERE r.created_by = :me AND r.created_at >="
                "   (now() AT TIME ZONE t.timezone)::date::timestamp AT TIME ZONE t.timezone"
                " ) AS today"
            ),
            {"s": student_id, "me": db.user_id},
        )
    ).one()
    if counts.waiting >= MAX_WAITING:
        raise HTTPException(
            status_code=409, detail="too many requests are waiting for the school already"
        )
    if counts.today >= MAX_PER_DAY:
        raise HTTPException(status_code=429, detail="too many requests today; try tomorrow")
    request_id = await _write(
        db,
        "INSERT INTO student_leave_requests (student_id, from_date, to_date, reason)"
        " VALUES (:s, :f, :t, :r) RETURNING id",
        {"s": student_id, "f": body.from_date, "t": body.to_date, "r": body.reason},
    )
    return await _written(db, student_id, request_id)


@parent_router.post(
    "/children/{student_id}/leave-requests/{request_id}/withdraw",
    operation_id="withdrawMyChildLeaveRequest",
    dependencies=[SHORT_LOCK_WAIT],
    responses={409: {"model": ApiError, "description": "Can no longer be withdrawn"}},
)
async def withdraw_my_child_leave_request(
    student_id: MyChild, request_id: UUID, db: CurrentTenantDB
) -> MyLeaveRequest:
    """Safe to repeat."""
    await _lock(db, f"leave:{student_id}")
    await _still_mine(db, student_id)
    found = await _my_request(db, student_id, request_id)
    if found is None:
        raise not_found("leave request")
    if found.status == "withdrawn":
        return found
    if not found.can_withdraw:
        raise HTTPException(status_code=409, detail="this request can no longer be withdrawn")
    await db.session.execute(
        text(
            "UPDATE student_leave_requests SET status = 'withdrawn', note = NULL,"
            " version = version + 1 WHERE id = :id"
        ),
        {"id": request_id},
    )
    return await _written(db, student_id, request_id)


# ---- The school ----

router = APIRouter(
    dependencies=[
        Depends(no_store),
        Depends(require_flag(LEAVE_FLAG)),
        Depends(require_flag(PARENT_FLAG)),
    ],
)

# The child's section now decides whose request it is; without one, the office of their branch.
_FROM = (
    " FROM student_leave_requests r"
    " JOIN students st ON st.id = r.student_id"
    " LEFT JOIN enrollments e ON e.student_id = r.student_id AND e.session_id = :session"
    " LEFT JOIN sections sec ON sec.id = e.section_id"
    " LEFT JOIN classes c ON c.id = sec.class_id"
)
_SCOPED = _FROM + (
    " WHERE (e.section_id = ANY(:sections) OR (e.id IS NULL"
    "   AND (CAST(:office AS uuid[]) IS NULL OR st.branch_id = ANY(:office))))"
)
# Plain literals only, so that no value can ever be formatted into the SQL.
_ROW = (
    "SELECT r.id, r.student_id, st.admission_no,"
    " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS name,"
    " c.name AS class_name, sec.name AS section_name, e.section_id, r.from_date, r.to_date,"
    " r.reason, r.status, r.note, r.created_at, r.updated_at, r.version,"
    " st.status = 'active' AND coalesce(e.status = 'enrolled', false) AS live"
)
# `waiting` counts what can still be decided, whatever the filter.
_COUNTS = (
    "SELECT count(*) FILTER (WHERE CAST(:status AS text) IS NULL OR r.status = :status) AS total,"
    " count(*) FILTER (WHERE r.status = 'pending' AND st.status = 'active'"
    "   AND coalesce(e.status = 'enrolled', false)) AS waiting"
)
_PAGE = (
    " AND (CAST(:status AS text) IS NULL OR r.status = :status)"
    " ORDER BY r.status <> 'pending',"
    " CASE WHEN r.status = 'pending' THEN r.created_at END, r.created_at DESC, r.id"
    " LIMIT :n OFFSET :o"
)


def _real_phone(value: str | None) -> str:
    """phone_key, but "" for placeholders such as 0 or 00000000000, which many people share."""
    key = phone_key(value)
    return key if len(key) >= 10 and len(set(key[1:])) > 1 else ""


async def _own_children(db: CurrentTenantDB, student_ids: list[UUID]) -> set[UUID]:
    """The children the caller is a guardian of. A teacher who is also a parent has two logins,
    so besides the login itself, the caller's staff record is compared with the child's
    guardians by CNIC and phone (this school only, never by name). The answer doesn't say what
    matched; a false match only sends the request to a colleague."""
    staff = (
        await db.session.execute(
            text("SELECT cnic, phone FROM staff WHERE user_id = :me"), {"me": db.user_id}
        )
    ).all()
    cnics = {cnic_key(r.cnic) for r in staff} - {""}
    phones = {_real_phone(r.phone) for r in staff} - {""}
    rows = await db.session.execute(
        text(
            "SELECT sg.student_id, g.user_id, g.cnic, g.phone FROM student_guardians sg"
            " JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = ANY(:ids)"
        ),
        {"ids": student_ids},
    )
    return {
        r.student_id
        for r in rows
        if r.user_id == db.user_id or cnic_key(r.cnic) in cnics or _real_phone(r.phone) in phones
    }


async def _scope(db: CurrentTenantDB, access: Access, key: str) -> dict[str, Any]:
    """The query values for the requests the caller may use with permission `key`."""
    office = access.allowed_branch_ids(OFFICE)  # None = all branches
    allowed = access.allowed_branch_ids(key)
    if office is None:
        office = allowed
    elif allowed is not None:
        office &= allowed
    return {
        "session": (await current_term(db)).session_id,
        "sections": await section_ids(db, access, key),
        "office": None if office is None else sorted(office),
    }


def _staff_row(r: Any, today: date, manage: set[UUID], own: set[UUID]) -> LeaveRequest:
    return LeaveRequest(
        id=r.id,
        student_id=r.student_id,
        admission_no=r.admission_no,
        name=r.name,
        class_name=r.class_name,
        section_name=r.section_name,
        from_date=r.from_date,
        to_date=r.to_date,
        days=_days(r.from_date, r.to_date),
        reason=r.reason,
        status=r.status,
        note=r.note,
        asked_at=r.created_at,
        decided_at=r.updated_at if r.status in ("approved", "rejected") else None,
        version=r.version,
        own_child=r.student_id in own,
        can_decide=r.section_id in manage
        and r.student_id not in own
        and _undecidable(r, today) is None,
    )


def _undecidable(r: Any, today: date) -> str | None:
    if not r.live:
        return "the child is not enrolled and active now"
    if r.status == "withdrawn":
        return "the parent withdrew this request"
    if r.status != "pending" and r.to_date < today:
        return "the last day has passed, so the decision stays"
    return None


@router.get("/leave-requests", operation_id="listLeaveRequests")
async def list_leave_requests(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    status: LeaveStatus | None = None,
    page: Page = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> LeaveRequests:
    """A teacher gets their class sections, office staff their branches."""
    today = await school_today(db)
    params = await _scope(db, access, VIEW)
    params["status"] = status
    counts = (await db.session.execute(text(_COUNTS + _SCOPED), params)).one()
    found = await db.session.execute(
        text(_ROW + _SCOPED + _PAGE),
        {**params, "n": page_size, "o": (page - 1) * page_size},
    )
    rows = found.all()
    own = await _own_children(db, [r.student_id for r in rows])
    manage = set(await section_ids(db, access, MANAGE))
    return LeaveRequests(
        today=today,
        waiting=counts.waiting,
        items=[_staff_row(r, today, manage, own) for r in rows],
        total=counts.total,
        page=page,
        page_size=page_size,
    )


@router.put(
    "/leave-requests/{request_id}/decision",
    operation_id="decideLeaveRequest",
    dependencies=[SHORT_LOCK_WAIT],
    responses={
        409: {
            "model": ApiError,
            "description": "Changed by someone else (reload), withdrawn, past, not enrolled, or"
            " overlaps another request",
        }
    },
)
async def decide_leave_request(
    request_id: UUID,
    body: LeaveDecision,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> LeaveRequest:
    """Approve or reject, or change that decision. Attendance marks are not touched."""
    if body.decision == "rejected" and body.note is None:
        raise HTTPException(status_code=422, detail="a rejection needs a note for the parent")
    child = (
        await db.session.execute(
            text("SELECT student_id FROM student_leave_requests WHERE id = :id"),
            {"id": request_id},
        )
    ).scalar_one_or_none()
    if child is None:
        raise not_found("leave request")
    # Wait for the child's turn first: everything below is read as it is after the wait.
    await _lock(db, f"leave:{child}")
    access = await load_access(db.session, access.user_id)
    if not access.has(MANAGE):
        raise HTTPException(status_code=403, detail=DENIED)
    today = await school_today(db)
    params = {**await _scope(db, access, MANAGE), "id": request_id}
    row = (await db.session.execute(text(_ROW + _SCOPED + " AND r.id = :id"), params)).first()
    if row is None:
        raise not_found("leave request")
    if await _own_children(db, [child]):
        raise HTTPException(status_code=403, detail="you cannot decide about your own child")
    if row.version != body.version:
        raise HTTPException(status_code=409, detail=_CHANGED)
    if why := _undecidable(row, today):
        raise HTTPException(status_code=409, detail=why)
    done = await _write(
        db,
        "UPDATE student_leave_requests SET status = :st, note = :note, version = version + 1"
        " WHERE id = :id AND version = :v RETURNING id",
        {
            "st": body.decision,
            "note": body.note if body.decision == "rejected" else None,
            "id": request_id,
            "v": body.version,
        },
    )
    if done is None:  # someone else got there between the read and the write
        raise HTTPException(status_code=409, detail=_CHANGED)
    # read back without the scope: the child may be moved at any moment, the decision is made
    updated = (await db.session.execute(text(_ROW + _FROM + " WHERE r.id = :id"), params)).one()
    return _staff_row(updated, today, set(params["sections"]), set())
