"""Attendance alerts to parents by Web Push (flag `attendance_alerts`, with `parent_portal`).

Saving today's sheet only writes rows (`queue`, in the save's transaction). The worker
(`deliver_all`) sends them after the school's undo window: one row per child, day and parent
login, so a change inside the window sends only the last status, a change after sending sends
one correction, and the same status again sends nothing.

Sending: rows are claimed (SKIP LOCKED + a lease) in a short transaction, sent with no database
connection held, then marked. If the worker dies between send and mark, the lease runs out and
the message is sent again: that rare duplicate has the same notification tag, so the phone shows
one. Nothing is ever sent after the day it is about (school timezone).
"""

import asyncio
import json
import logging
import random
import time
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Annotated
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core import push
from app.core.flags import enabled_flags, require_flag
from app.core.parents import FLAG as PARENT_FLAG
from app.core.rbac import Access, require_parent
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB, set_job_context

logger = logging.getLogger("app.attendance.alerts")

FLAG = "attendance_alerts"
DEFAULT_UNDO_MINUTES = 5
MAX_ATTEMPTS = 5
BACKOFF_MINUTES = (1, 5, 15, 30)  # after the 1st, 2nd, 3rd, 4th failure
BATCH = 20  # rows a school claims at a time
# Each school sends in its own loop with its own limit, so one whose push addresses hang holds
# nobody else up (until TOTAL_SENDS / SCHOOL_SENDS schools hang at once).
SCHOOL_SENDS = 10
TOTAL_SENDS = 100
DB_AT_ONCE = 5  # claim and mark transactions; none is open while sending
RUN_SECONDS = 45.0  # no new claim after this; the next run continues
SEND_UNTIL = 200.0  # no new send after this: a row still waiting for a slot is handed back
LEASE_MINUTES = 5  # longer than SEND_UNTIL plus one send
MORNING_ENDS = 11  # o'clock: a later mark is not when the child arrived, so no time is given
KEEP_DAYS = 90  # alert rows older than this are removed at night
PURGE_BATCH = 1000

# Server-side message text, keyed by language then status, so Urdu can be added later.
MESSAGES: dict[str, dict[str, str]] = {
    "en": {
        "P": "{name} has reached school. Today's attendance is marked: Present.",
        "L": "{name} reached school late today.",
        "P_timed": "{name} has reached school. Today's attendance is marked: Present ({time}).",
        "L_timed": "{name} reached school late today ({time}).",
        "A": "{name} is absent today (not in class at attendance time). Please contact the"
        " school if this is wrong.",
        "HD": "{name} is marked half day today.",
        "correction": "Update: {name} is marked {status}.",
        "status_P": "Present",
        "status_L": "Late",
        "status_A": "Absent",
        "status_HD": "Half day",
        "status_LV": "On leave",
    }
}


def message(status: str, told: str | None, name: str, at: datetime, lang: str = "en") -> str:
    """`at`: when the mark was saved, school time."""
    words = MESSAGES[lang]
    if told is not None:
        return words["correction"].format(name=name, status=words[f"status_{status}"])
    timed = status in ("P", "L") and at.hour < MORNING_ENDS
    key = f"{status}_timed" if timed else status
    return words[key].format(name=name, time=f"{at:%I:%M %p}".lstrip("0"))


def _on(flags: Iterable[str]) -> bool:
    return {FLAG, PARENT_FLAG} <= set(flags)


# ---- Queueing: part of saving the sheet. Writes rows only. ----

# The saved marks are picked out first (MATERIALIZED): under RLS the planner expects one row, and
# joining everything in one go took 300 ms for a class of 60.
_QUEUE = text(
    "WITH marks AS MATERIALIZED ("
    "  SELECT e.student_id, a.date, a.status FROM student_attendance a"
    "  JOIN enrollments e ON e.id = a.enrollment_id"
    "  WHERE a.date = :d AND a.enrollment_id = ANY(:ids))"
    " INSERT INTO attendance_alerts (student_id, date, user_id, status, due_at)"
    " SELECT DISTINCT m.student_id, m.date, u.id, m.status, now() + make_interval("
    "   mins => coalesce((SELECT undo_minutes FROM attendance_settings), :undo))"
    " FROM marks m"
    " JOIN student_guardians sg ON sg.student_id = m.student_id"
    " JOIN guardians g ON g.id = sg.guardian_id"
    " JOIN users u ON u.id = g.user_id AND u.status = 'active'"
    # leave alone is never an alert; it can be a correction of one
    " WHERE m.status <> 'LV' OR EXISTS (SELECT 1 FROM attendance_alerts x"
    "   WHERE x.student_id = m.student_id AND x.date = m.date AND x.user_id = u.id)"
    " ORDER BY m.student_id, u.id"
    " ON CONFLICT (tenant_id, student_id, date, user_id) DO UPDATE SET"
    "   status = excluded.status, due_at = excluded.due_at, state = 'pending', attempts = 0"
    " WHERE attendance_alerts.status <> excluded.status"
)


async def queue(db: CurrentTenantDB, day: date, enrollment_ids: list[UUID]) -> None:
    """Call with today's rows that the save inserted or changed."""
    if not enrollment_ids or not _on(await enabled_flags(db.session)):
        return
    await db.session.execute(
        _QUEUE, {"d": day, "ids": enrollment_ids, "undo": DEFAULT_UNDO_MINUTES}
    )


# ---- The worker ----


@dataclass
class _Message:
    alert_id: UUID
    status: str
    payload: bytes
    topic: str
    phones: list[push.Phone]
    results: list[push.Sent | None] = field(default_factory=list)  # None: not tried


@dataclass
class _Batch:
    token: UUID
    messages: list[_Message]
    deadline: float  # monotonic: the end of the school's day
    more: bool


_SCHOOL = text(
    "SELECT t.name, t.status, t.timezone, b.logo_key,"
    " (now() AT TIME ZONE t.timezone)::date AS today,"
    " extract(epoch FROM ((now() AT TIME ZONE t.timezone)::date + 1)::timestamp"
    "   AT TIME ZONE t.timezone - now()) AS seconds_left"
    " FROM tenants t LEFT JOIN tenant_branding b ON b.tenant_id = t.id"
)

_DUE = text(
    "SELECT id, student_id, user_id, sent_status, attempts FROM attendance_alerts"
    " WHERE state = 'pending' AND date = :today AND due_at <= now()"
    " AND (claimed_until IS NULL OR claimed_until < now())"
    " ORDER BY due_at, id LIMIT :n FOR NO KEY UPDATE SKIP LOCKED"
)

# A second statement, after the rows are locked: a save committed before the lock is seen, and
# one still running waits for the lock and re-queues.
_DETAILS = text(
    "SELECT al.id, a.status, a.marked_at AT TIME ZONE :tz AS marked_at, st.first_name,"
    " u.status = 'active'"
    "   AND NOT coalesce(u.temp_password_expires_at <= now(), false) AS login_ok,"
    " u.token_version, u.mute_present_alerts AS muted,"
    " EXISTS (SELECT 1 FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id"
    "   WHERE sg.student_id = al.student_id AND g.user_id = al.user_id) AS linked"
    " FROM attendance_alerts al"
    " JOIN users u ON u.id = al.user_id"
    " JOIN students st ON st.id = al.student_id"
    " LEFT JOIN LATERAL (SELECT a.status, a.marked_at FROM student_attendance a"
    "   JOIN enrollments e ON e.id = a.enrollment_id"
    "   WHERE e.student_id = al.student_id AND a.date = al.date"
    "   ORDER BY a.marked_at DESC LIMIT 1) a ON true"
    " WHERE al.id = ANY(:ids)"
)

_PHONES = text(
    "SELECT p.id, p.user_id, p.endpoint, p.p256dh, p.auth FROM push_subscriptions p"
    " JOIN users u ON u.id = p.user_id AND u.token_version = p.token_version"
    " WHERE p.user_id = ANY(:users)"
)

_DECIDE = text(
    "UPDATE attendance_alerts SET status = coalesce(:status, status), state = :state,"
    " claim = :claim, claimed_until = CASE WHEN CAST(:claim AS uuid) IS NULL THEN NULL"
    "   ELSE now() + make_interval(mins => :lease) END,"
    " attempts = attempts + CASE WHEN CAST(:claim AS uuid) IS NULL THEN 0 ELSE 1 END"
    " WHERE id = :id"
)


async def _context(conn: AsyncConnection, tenant_id: UUID) -> None:
    await set_job_context(conn, tenant_id)
    await conn.execute(text("SET LOCAL statement_timeout = '30s'"))


async def _claim(engine: AsyncEngine, tenant_id: UUID, can_send: bool) -> _Batch | None:
    started = time.monotonic()
    async with engine.begin() as conn:
        await _context(conn, tenant_id)
        if (await conn.execute(text("SELECT current_user"))).scalar_one() != "fss_app":
            raise RuntimeError("alerts must be sent as fss_app")  # RLS scopes every query
        school = (await conn.execute(_SCHOOL)).one()
        await conn.execute(
            text(
                "UPDATE attendance_alerts SET state = 'expired', claim = NULL,"
                " claimed_until = NULL WHERE state = 'pending' AND date < :today"
            ),
            {"today": school.today},
        )
        flags = list((await conn.execute(text("SELECT enabled_feature_flags()"))).scalars())
        module_on = (
            await conn.execute(
                text("SELECT enabled FROM tenant_modules WHERE module_key = 'attendance'")
            )
        ).scalar_one_or_none()
        on = bool(module_on) and _on(flags) and school.status != "suspended"
        if on and not can_send:
            return None  # not set up: rows wait, and expire with the day
        due = (await conn.execute(_DUE, {"today": school.today, "n": BATCH})).all()
        if not due:
            return None
        ids = [r.id for r in due]
        details = {
            r.id: r for r in await conn.execute(_DETAILS, {"ids": ids, "tz": school.timezone})
        }
        phones: dict[UUID, list[push.Phone]] = {}
        for p in await conn.execute(_PHONES, {"users": list({r.user_id for r in due})}):
            phones.setdefault(p.user_id, []).append(push.Phone(p.id, p.endpoint, p.p256dh, p.auth))

        token = uuid4()
        messages: list[_Message] = []
        decisions: list[dict[str, object]] = []
        for row in due:
            d = details[row.id]
            state = "pending"
            claim: UUID | None = None
            if not (on and d.login_ok and d.linked) or d.status is None:
                state = "skipped"
            elif d.status == row.sent_status:
                state = "sent"  # changed back before anything was sent: nothing new to say
            elif row.sent_status is None and (d.status == "LV" or (d.status == "P" and d.muted)):
                state = "skipped"
            elif row.user_id not in phones:
                state = "no_phone"
            elif row.attempts >= MAX_ATTEMPTS:  # the worker kept dying on it
                state = "failed"
            else:
                claim = token
                body = {
                    "v": 1,
                    "title": school.name,
                    "body": message(d.status, row.sent_status, d.first_name, d.marked_at),
                    "icon": school.logo_key,
                    "url": f"/parent/attendance?child={row.student_id}",
                    "tag": f"attendance-{row.student_id}-{school.today}",
                    "date": str(school.today),
                }
                messages.append(
                    _Message(
                        row.id,
                        d.status,
                        json.dumps(body, ensure_ascii=False).encode(),
                        push.topic_for(f"{tenant_id}:{row.id}"),
                        phones[row.user_id],
                    )
                )
            decisions.append(
                {
                    "id": row.id,
                    "status": d.status,
                    "state": state,
                    "claim": claim,
                    "lease": LEASE_MINUTES,
                }
            )
        await conn.execute(_DECIDE, decisions)
    return _Batch(token, messages, started + float(school.seconds_left), len(due) == BATCH)


# `status` may have changed while we were sending: then the row stays pending with the new
# window the save gave it, and the next send is the correction.
_SENT = text(
    "UPDATE attendance_alerts SET sent_status = :status, sent_at = now(), claim = NULL,"
    " claimed_until = NULL, state = CASE WHEN status = :status THEN 'sent' ELSE 'pending' END"
    " WHERE id = :id AND claim = :claim"
)
_NOT_SENT = text(
    "UPDATE attendance_alerts SET claim = NULL, claimed_until = NULL,"
    " state = CASE WHEN status = :status THEN CAST(:state AS text) ELSE state END,"
    " due_at = CASE WHEN status = :status AND CAST(:state AS text) = 'pending'"
    "   THEN now() + make_interval(mins => (CAST(:backoff AS int[]))"
    "     [least(greatest(attempts, 1), cardinality(CAST(:backoff AS int[])))])"
    "   ELSE due_at END"
    " WHERE id = :id AND claim = :claim"
)
_HAND_BACK = text(
    "UPDATE attendance_alerts SET claim = NULL, claimed_until = NULL,"
    " attempts = greatest(attempts - 1, 0) WHERE id = :id AND claim = :claim"
)


async def _record(engine: AsyncEngine, tenant_id: UUID, batch: _Batch) -> int:
    sent = 0
    async with engine.begin() as conn:
        await _context(conn, tenant_id)
        attempts = {
            r.id: r.attempts
            for r in await conn.execute(
                text(
                    "SELECT id, attempts FROM attendance_alerts WHERE id = ANY(:ids)"
                    # the order saving takes them in: no deadlock
                    " ORDER BY student_id, user_id FOR NO KEY UPDATE"
                ),
                {"ids": [m.alert_id for m in batch.messages]},
            )
        }
        gone: list[dict[str, object]] = []
        for m in batch.messages:
            gone += [
                {"id": p.id, "p": p.p256dh}
                for p, r in zip(m.phones, m.results, strict=True)
                if r == "gone"
            ]
            values = {"id": m.alert_id, "claim": batch.token, "status": m.status}
            if "ok" in m.results:
                sent += 1
                await conn.execute(_SENT, values)
                continue
            if None in m.results:  # out of time before it was tried: hand it back
                await conn.execute(_HAND_BACK, values)
                continue
            if "retry" in m.results:
                state = "pending" if attempts[m.alert_id] < MAX_ATTEMPTS else "failed"
            elif "rejected" in m.results:
                state = "failed"
            else:
                state = "no_phone"
            await conn.execute(_NOT_SENT, {**values, "state": state, "backoff": [*BACKOFF_MINUTES]})
        if gone:
            await conn.execute(
                text("DELETE FROM push_subscriptions WHERE id = :id AND p256dh = :p"), gone
            )
    return sent


@dataclass(frozen=True)
class _Run:
    engine: AsyncEngine
    client: httpx.AsyncClient
    started: float  # monotonic
    sends: asyncio.Semaphore  # all schools together
    db: asyncio.Semaphore
    totals: dict[str, int]


async def _send_batch(
    run: _Run, key: push.Vapid, batch: _Batch, school_sends: asyncio.Semaphore
) -> None:
    async def one(m: _Message, phone: push.Phone) -> push.Sent | None:
        async with school_sends, run.sends:
            if time.monotonic() >= run.started + SEND_UNTIL:
                return None  # not tried
            left = int(batch.deadline - time.monotonic())
            if left <= 0:
                return "retry"  # the day ended while it waited: the row expires
            return await push.send(run.client, key, phone, m.payload, ttl=left, topic=m.topic)

    async def all_phones(m: _Message) -> None:
        m.results = list(await asyncio.gather(*(one(m, p) for p in m.phones)))

    await asyncio.gather(*(all_phones(m) for m in batch.messages))


async def _deliver_school(run: _Run, tenant_id: UUID) -> None:
    """One school, a batch at a time, until nothing is due or the run is out of time."""
    key = push.vapid()
    school_sends = asyncio.Semaphore(SCHOOL_SENDS)
    more = True
    while more:
        async with run.db:
            if time.monotonic() >= run.started + RUN_SECONDS:
                return
            batch = await _claim(run.engine, tenant_id, key is not None)
        if batch is None:
            return
        more = batch.more
        if key is None or not batch.messages:
            continue
        await _send_batch(run, key, batch, school_sends)
        async with run.db:
            sent = await _record(run.engine, tenant_id, batch)
        run.totals["tried"] += len(batch.messages)
        run.totals["sent"] += sent


async def deliver_all(
    engine: AsyncEngine, transport: httpx.AsyncBaseTransport | None = None
) -> dict[str, int]:
    """Every school, side by side. `transport` is for tests only."""
    async with engine.begin() as conn:
        ids = list((await conn.execute(text("SELECT fee_check_school_ids()"))).scalars())
    random.SystemRandom().shuffle(ids)
    totals = {"tried": 0, "sent": 0, "errors": 0}
    async with push.push_client(transport) as client:
        run = _Run(
            engine,
            client,
            time.monotonic(),
            asyncio.Semaphore(TOTAL_SENDS),
            asyncio.Semaphore(DB_AT_ONCE),
            totals,
        )

        async def school(tenant_id: UUID) -> None:
            try:
                await _deliver_school(run, tenant_id)
            except Exception as exc:  # one school never stops the rest; no message: row values
                totals["errors"] += 1
                logger.error(
                    json.dumps(
                        {
                            "event": "attendance_alerts_failed",
                            "tenant_id": str(tenant_id),
                            "error": type(exc).__name__,
                        }
                    )
                )

        await asyncio.gather(*(school(t) for t in ids))
    return totals


# ---- Retention (the nightly cleanup) ----


async def purge_old(engine: AsyncEngine) -> int:
    """Delete alert rows older than KEEP_DAYS in every school, a small transaction at a time."""
    async with engine.begin() as conn:
        ids = list((await conn.execute(text("SELECT fee_check_school_ids()"))).scalars())
    removed = 0
    for tenant_id in ids:
        try:
            while True:
                async with engine.begin() as conn:
                    await _context(conn, tenant_id)
                    today: date = (
                        await conn.execute(
                            text("SELECT (now() AT TIME ZONE timezone)::date FROM tenants")
                        )
                    ).scalar_one()
                    n = (
                        await conn.execute(
                            text(
                                "DELETE FROM attendance_alerts WHERE id IN (SELECT id FROM"
                                " attendance_alerts WHERE date < :before LIMIT :n)"
                            ),
                            {"before": today - timedelta(days=KEEP_DAYS), "n": PURGE_BATCH},
                        )
                    ).rowcount
                removed += n
                if n < PURGE_BATCH:
                    break
        except Exception as exc:  # one school's failure must not keep the others' rows
            logger.error(
                "attendance alert cleanup failed for school %s (%s)", tenant_id, type(exc).__name__
            )
    return removed


# ---- The parent's side: mounted under /api/v1/parent by the attendance parent router ----

parent_router = APIRouter(
    dependencies=[Depends(require_flag(FLAG))],
    responses={409: {"model": ApiError, "description": "Alerts are not set up on the server"}},
)

Parent = Annotated[Access, Depends(require_parent)]


class AlertSettings(BaseModel):
    sending_configured: bool
    public_key: str | None  # the browser's applicationServerKey (base64url)
    mute_present: bool
    phones: int  # this login's phones that are turned on


class PhoneIn(BaseModel):
    # no constraints here: a validation error would echo the values back
    endpoint: str = ""
    p256dh: str = ""
    auth: str = ""


class PhoneOff(BaseModel):
    endpoint: str = ""


class Phones(BaseModel):
    phones: int


class Mute(BaseModel):
    mute_present: bool


@parent_router.get("/alerts", operation_id="getMyAlertSettings")
async def get_my_alert_settings(
    request: Request, db: CurrentTenantDB, access: Parent
) -> AlertSettings:
    muted: bool = (
        await db.session.execute(
            text("SELECT mute_present_alerts FROM users WHERE id = :u"), {"u": access.user_id}
        )
    ).scalar_one()
    key = push.public_key()
    return AlertSettings(
        sending_configured=key is not None,
        public_key=key,
        mute_present=muted,
        phones=await push.count_phones(db.session, access.user_id, request.state.token_version),
    )


@parent_router.put(
    "/alerts/phone",
    operation_id="turnOnMyAlerts",
    responses={422: {"model": ApiError, "description": "Not a supported push subscription"}},
)
async def turn_on_my_alerts(
    body: PhoneIn, request: Request, db: CurrentTenantDB, access: Parent
) -> Phones:
    """Safe to repeat (call it on app start while the browser has a subscription). The phone
    leaves whatever other login had it."""
    if push.public_key() is None:
        raise HTTPException(status_code=409, detail="alerts are not set up yet")
    if not push.allowed_endpoint(body.endpoint) or not push.valid_keys(body.p256dh, body.auth):
        raise HTTPException(status_code=422, detail="this browser's push service is not supported")
    n = await push.add_phone(
        db.session,
        access.user_id,
        request.state.token_version,
        body.endpoint,
        body.p256dh,
        body.auth,
    )
    return Phones(phones=n)


@parent_router.post("/alerts/phone/off", operation_id="turnOffMyAlerts", status_code=204)
async def turn_off_my_alerts(body: PhoneOff, db: CurrentTenantDB, access: Parent) -> Response:
    await push.drop_phone(db.session, body.endpoint, only_user=access.user_id)
    return Response(status_code=204)


@parent_router.put("/alerts/mute", operation_id="setMyAlertMute")
async def set_my_alert_mute(body: Mute, db: CurrentTenantDB, access: Parent) -> Mute:
    """Mutes "present" alerts only. Late, half day, absent and corrections cannot be muted."""
    await db.session.execute(
        text(
            "UPDATE users SET mute_present_alerts = :m"
            " WHERE id = :u AND mute_present_alerts <> :m"  # no write, no audit row
        ),
        {"m": body.mute_present, "u": access.user_id},
    )
    return body
