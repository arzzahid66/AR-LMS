"""Leave requests for students (handoff m3-leave-requests)."""

import asyncio
import json
import logging
import statistics
import time
from collections.abc import AsyncIterator, Coroutine
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any
from uuid import uuid4
from zoneinfo import ZoneInfo

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, set_context
from tests.test_attendance_alerts import (
    FakePush,
    Parent,
    Phone,
    World,
    fake,  # noqa: F401 (fixture)
    run,
    vapid_key,  # noqa: F401 (fixture)
    worlds,  # noqa: F401 (fixture)
)
from tests.test_attendance_api import Room, _body, _h, _room, _user

pytestmark = pytest.mark.anyio

A = "/api/v1/attendance"
L = f"{A}/leave-requests"
P = "/api/v1/parent/children"


@dataclass
class Kid:
    w: World
    id: str
    parent: Parent

    @property
    def url(self) -> str:
        return f"{P}/{self.id}/leave-requests"

    async def ask(
        self,
        first: int = 0,
        last: int | None = None,
        reason: str = "fever",
        by: Parent | None = None,
    ) -> httpx.Response:
        """Days counted from the school's today."""
        today = self.w.s.today
        return await self.w.client.post(
            self.url,
            headers=(by or self.parent).h,
            json={
                "from_date": str(today + timedelta(days=first)),
                "to_date": str(today + timedelta(days=first if last is None else last)),
                "reason": reason,
            },
        )

    async def asked(self, first: int = 0, last: int | None = None) -> dict[str, Any]:
        r = await self.ask(first, last)
        assert r.status_code == 201, r.text
        out: dict[str, Any] = r.json()
        return out

    async def mine(self, by: Parent | None = None) -> dict[str, Any]:
        r = await self.w.client.get(self.url, headers=(by or self.parent).h)
        assert r.status_code == 200, r.text
        assert r.headers["cache-control"] == "no-store"
        out: dict[str, Any] = r.json()
        return out

    async def withdraw(self, request_id: str, by: Parent | None = None) -> httpx.Response:
        return await self.w.client.post(
            f"{self.url}/{request_id}/withdraw", headers=(by or self.parent).h
        )


async def _kid(w: World, enrollment: str) -> Kid:
    return Kid(w, await w.student(enrollment), await w.parent(enrollment, phone=False))


async def _decide(
    w: World,
    request: dict[str, Any],
    decision: str = "approved",
    *,
    version: int | None = None,
    note: str | None = None,
    h: dict[str, str] | None = None,
) -> httpx.Response:
    return await w.client.put(
        f"{L}/{request['id']}/decision",
        headers=h or _h(w.school),
        json={"decision": decision, "note": note, "version": version or request.get("version", 1)},
    )


async def _list(w: World, h: dict[str, str] | None = None, **params: object) -> dict[str, Any]:
    r = await w.client.get(L, headers=h or _h(w.school), params=params)  # type: ignore[arg-type]
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    out: dict[str, Any] = r.json()
    return out


async def _sheet(
    w: World, room: Room | None = None, day: date | None = None
) -> dict[str, tuple[str | None, str | None]]:
    """student -> (status, leave)"""
    r = await w.client.get(
        f"{A}/sections/{(room or w.s.mine).section}",
        headers=_h(w.school),
        params={"date": str(day)} if day else {},
    )
    assert r.status_code == 200, r.text
    return {s["student_id"]: (s["status"], s["leave"]) for s in r.json()["students"]}


async def _past(w: World, student: str, first: int, last: int, status: str) -> str:
    """A request as it would be left over from earlier days (the API would refuse the dates)."""
    [row] = await w.sql(
        "INSERT INTO student_leave_requests (student_id, from_date, to_date, reason, status)"
        " VALUES (:s, :f, :t, 'old', :st) RETURNING id",
        s=student,
        f=w.s.today + timedelta(days=first),
        t=w.s.today + timedelta(days=last),
        st=status,
    )
    return str(row.id)


@pytest.fixture
async def lv(
    worlds: tuple[World, World],  # noqa: F811
    owner_engine: AsyncEngine,
) -> AsyncIterator[tuple[World, World]]:
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        before = (
            await conn.execute(text("SELECT stage FROM feature_flags WHERE key = 'leave_requests'"))
        ).scalar_one()
        await conn.execute(
            text("UPDATE feature_flags SET stage = 'pilot' WHERE key = 'leave_requests'")
        )
    for w in worlds:
        await w.sql(
            "INSERT INTO feature_flag_tenants (tenant_id, flag_key) VALUES (:t, 'leave_requests')",
            t=w.school.id,
        )
    yield worlds
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        await conn.execute(
            text("UPDATE feature_flags SET stage = :s WHERE key = 'leave_requests'"), {"s": before}
        )


async def test_ask_decide_and_sheet(lv: tuple[World, World]) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    today = w.s.today

    made = await kid.asked(0, 2)
    assert (made["status"], made["days"], made["note"]) == ("pending", 3, None)
    assert made["decided_at"] is None and made["can_withdraw"]
    assert (await _sheet(w))[kid.id] == (None, "pending")
    assert (await _sheet(w, day=today - timedelta(days=1)))[kid.id] == (None, None)

    day = await _list(w)
    assert (day["waiting"], day["total"]) == (1, 1)
    [item] = day["items"]
    assert (item["class_name"], item["section_name"], item["reason"]) == ("G1", "A", "fever")
    assert item["can_decide"] and not item["own_child"] and item["version"] == 1

    r = await _decide(w, item, h=w.s.teacher)
    assert r.status_code == 200, r.text
    approved = r.json()
    assert (approved["status"], approved["version"]) == ("approved", 2)
    assert approved["decided_at"] and approved["can_decide"]
    assert (await _sheet(w))[kid.id] == (None, "approved")  # nothing is written (R7.4)
    assert await w.sql("SELECT 1 AS x FROM student_attendance") == []
    assert (await _list(w))["waiting"] == 0

    # the teacher may choose otherwise; a later decision never touches the saved mark
    await w.save("P", "P", "P")
    assert (await _sheet(w))[kid.id] == ("P", "approved")
    r = await _decide(w, approved, "rejected")
    assert r.status_code == 422, r.text
    r = await _decide(w, approved, "rejected", note="  exams this week ")
    assert r.status_code == 200, r.text
    assert (await _sheet(w))[kid.id] == ("P", None)
    seen = (await kid.mine())["items"][0]
    assert (seen["status"], seen["note"], seen["can_withdraw"]) == (
        "rejected",
        "exams this week",
        False,
    )
    assert set(seen) == {
        *("id", "from_date", "to_date", "days", "reason", "status", "note"),
        *("asked_at", "decided_at", "can_withdraw"),
    }
    r = await _decide(w, r.json(), "approved", note="ignored")
    assert r.status_code == 200 and r.json()["note"] is None, r.text

    log = await w.sql(
        "SELECT actor_user_id, after ->> 'status' AS status FROM audit_log"
        " WHERE table_name = 'student_leave_requests' ORDER BY id"
    )
    assert [r.status for r in log] == ["pending", "approved", "rejected", "approved"]
    assert [r.actor_user_id for r in log][:2] == [kid.parent.user_id, w.s.teacher_id]


async def test_leave_and_alerts(
    lv: tuple[World, World],
    app_engine: AsyncEngine,
    fake: FakePush,  # noqa: F811
) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    await w.turn_on(kid.parent, kid.parent.phone)
    made = await kid.asked(0)
    assert (await _decide(w, made)).status_code == 200
    await w.save("LV", "P", "P")
    assert await w.rows() == []  # an approved leave saved as leave tells nobody

    await w.save("A", "P", "P")
    await w.due()
    await run(app_engine, fake)
    await w.save("LV", "P", "P")
    await w.due()
    await run(app_engine, fake)
    assert kid.parent.phone.texts(fake)[1] == "Update: Ali is marked On leave."
    assert "fever" not in json.dumps(kid.parent.phone.received(fake))


async def test_dates(lv: tuple[World, World]) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    mine = await kid.mine()
    today = w.s.today
    assert mine["can_request"] and mine["max_days"] == 30
    assert (mine["earliest"], mine["latest"]) == (
        str(today - timedelta(days=3)),
        str(today + timedelta(days=60)),
    )
    for first, last in ((-4, -4), (60, 61), (61, 61), (1, 31), (5, 4)):
        r = await kid.ask(first, last)
        assert r.status_code == 422, (first, last, r.text)
    for first, last in ((-3, -3), (1, 30), (60, 60)):
        r = await kid.ask(first, last)
        assert r.status_code == 201, (first, last, r.text)
    # the session is the tighter bound
    await w.sql(
        "UPDATE academic_sessions SET starts_on = :s, ends_on = :e WHERE is_current",
        s=today - timedelta(days=1),
        e=today + timedelta(days=40),
    )
    assert (await kid.ask(-2)).status_code == 422
    assert (await kid.ask(41)).status_code == 422
    assert (await kid.ask(-1)).status_code == 201


async def test_the_school_day_is_the_timezone_of_the_school(lv: tuple[World, World]) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    assert (await kid.mine())["today"] == str(datetime.now(ZoneInfo("Asia/Karachi")).date())
    seen = set()
    for zone in ("Etc/GMT+12", "Pacific/Kiritimati"):  # always on different days
        await w.sql("UPDATE tenants SET timezone = :z", z=zone)
        mine = await kid.mine()
        today = datetime.now(ZoneInfo(zone)).date()
        assert mine["today"] == str(today)
        assert mine["earliest"] == str(today - timedelta(days=3))
        seen.add(mine["today"])
    assert len(seen) == 2


async def test_texts(lv: tuple[World, World], caplog: pytest.LogCaptureFixture) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    today = str(w.s.today)
    for reason in ('"ab"', '"   a   "', json.dumps("x" * 501), r'"a\u0000bc"', r'"ab\ud800cd"'):
        r = await w.client.post(
            kid.url,
            headers={**kid.parent.h, "Content-Type": "application/json"},
            content=f'{{"from_date":"{today}","to_date":"{today}","reason":{reason}}}',
        )
        assert r.status_code == 422, (reason, r.status_code, r.text)
    for body in (
        rf'{{"from_date":"\ud800","to_date":"{today}","reason":"fever"}}',
        r'{"\ud800":1}',
        r'"\ud800"',
    ):
        r = await w.client.post(
            kid.url, headers={**kid.parent.h, "Content-Type": "application/json"}, content=body
        )
        assert r.status_code == 422, (body, r.status_code, r.text)
    with caplog.at_level(logging.DEBUG):
        made = await kid.ask(0, reason="  secret-reason " + "y" * 484)
        assert made.status_code == 201, made.text
        assert len(made.json()["reason"]) == 498
        for note in (r'"\ud800"', '""', json.dumps("n" * 501), r'"a\u0000"'):
            r = await w.client.put(
                f"{L}/{made.json()['id']}/decision",
                headers={**_h(w.school), "Content-Type": "application/json"},
                content=f'{{"decision":"rejected","version":1,"note":{note}}}',
            )
            assert r.status_code == 422, (note, r.status_code, r.text)
        r = await _decide(w, made.json(), "rejected", note="secret-note")
        assert r.status_code == 200, r.text
        assert (await kid.ask(0, reason="secret-again")).status_code == 201
        assert (await kid.ask(0, reason="secret-overlap")).status_code == 409
    assert "secret-" not in caplog.text


async def test_overlap(lv: tuple[World, World], app_engine: AsyncEngine) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    second = await w.parent(w.s.mine.enrollments[0], phone=False)
    got = await asyncio.gather(kid.ask(1, 3), kid.ask(3, 5, by=second), kid.ask(2, 2))
    assert sorted(r.status_code for r in got).count(201) >= 1
    rows = await w.sql("SELECT from_date, to_date FROM student_leave_requests ORDER BY from_date")
    for a, b in zip(rows, rows[1:], strict=False):
        assert a.to_date < b.from_date
    same = await asyncio.gather(*[kid.ask(10) for _ in range(4)])
    assert sorted(r.status_code for r in same) == [201, 409, 409, 409]

    # the database refuses it by itself, too
    with pytest.raises(DBAPIError, match="student_leave_no_overlap"):
        await _past(w, kid.id, 10, 10, "approved")

    # a rejected request frees the days; it can't come back once they are taken again
    [ten] = [
        i for i in (await _list(w))["items"] if i["from_date"] == str(w.s.today + timedelta(10))
    ]
    rejected = (await _decide(w, ten, "rejected", note="no")).json()
    assert (await kid.ask(10)).status_code == 201
    r = await _decide(w, rejected, "approved")
    assert r.status_code == 409 and "overlap" in r.json()["detail"], r.text
    assert (await kid.mine())["total"] >= 3


async def test_limits(lv: tuple[World, World]) -> None:
    w, _ = lv
    one, two, three = w.s.mine.enrollments
    parent = await w.parent(one, two, three, phone=False)
    kids = [Kid(w, await w.student(e), parent) for e in (one, two, three)]
    got = await asyncio.gather(*[kids[0].ask(i) for i in range(7)])
    assert sorted(r.status_code for r in got) == [201] * 5 + [409] * 2
    got = await asyncio.gather(*[kids[1].ask(i) for i in range(5)], kids[2].ask(0))
    assert [r.status_code for r in got].count(201) == 5  # 10 a day for this login
    assert [r.status_code for r in got].count(429) == 1
    # another guardian has their own day's allowance
    other = await w.parent(three, phone=False)
    assert (await kids[2].ask(20, by=other)).status_code == 201

    # the day starts at the school's midnight: yesterday's requests don't count
    await w.sql("ALTER TABLE student_leave_requests DISABLE TRIGGER audit_stamp")
    try:
        await w.sql(
            "UPDATE student_leave_requests SET created_at = (now() AT TIME ZONE 'Asia/Karachi')"
            "::date::timestamp AT TIME ZONE 'Asia/Karachi' - interval '1 second'"
        )
    finally:
        await w.sql("ALTER TABLE student_leave_requests ENABLE TRIGGER audit_stamp")
    assert (await kids[2].ask(30)).status_code == 201


async def test_two_decisions_at_once(lv: tuple[World, World]) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    for i in range(4):
        made = await kid.asked(i)
        got = await asyncio.gather(
            _decide(w, made, "approved"), _decide(w, made, "rejected", note="no", h=w.s.teacher)
        )
        assert sorted(r.status_code for r in got) == [200, 409], [r.text for r in got]
        [row] = await w.sql(
            "SELECT status, version FROM student_leave_requests WHERE id = :i", i=made["id"]
        )
        [won] = [r.json() for r in got if r.status_code == 200]
        assert (row.status, row.version) == (won["status"], 2)
    r = await _decide(w, made, version=1)  # stale
    assert r.status_code == 409 and "reload" in r.json()["detail"]


async def test_nobody_decides_for_their_own_child(lv: tuple[World, World]) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    made = await kid.asked(0)
    await w.sql(
        "WITH g AS (INSERT INTO guardians (family_id, user_id, first_name, relation)"
        " SELECT family_id, :u, 'N', 'mother' FROM students WHERE id = :s RETURNING id)"
        " INSERT INTO student_guardians (student_id, guardian_id) SELECT :s, id FROM g",
        u=w.s.teacher_id,
        s=kid.id,
    )
    [item] = (await _list(w, w.s.teacher))["items"]
    assert item["own_child"] and not item["can_decide"]
    r = await _decide(w, made, h=w.s.teacher)
    assert r.status_code == 403, r.text
    assert (await _decide(w, made)).status_code == 200  # somebody else may


async def test_who_may_see_and_decide(lv: tuple[World, World], owner_engine: AsyncEngine) -> None:
    w, other = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    neighbour = await _kid(w, w.s.mine.enrollments[1])
    far = await _kid(w, w.s.far.enrollments[0])
    stranger = await _kid(other, other.s.mine.enrollments[0])
    made = await kid.asked(0)
    theirs = await far.asked(0)
    await stranger.asked(0)

    # parents
    for h in (neighbour.parent.h, stranger.parent.h):
        for r in (
            await w.client.get(kid.url, headers={**h, "Host": w.school.host}),
            await w.client.post(f"{kid.url}/{made['id']}/withdraw", headers={**h}),
        ):
            assert r.status_code in (401, 404), r.text
    assert (await kid.ask(5, by=neighbour.parent)).status_code == 404
    r = await w.client.post(
        f"{neighbour.url}/{made['id']}/withdraw", headers=neighbour.parent.h
    )  # own child, somebody else's request
    assert r.status_code == 404
    assert (await neighbour.mine())["items"] == []
    for method, url in (("GET", L), ("PUT", f"{L}/{made['id']}/decision")):
        r = await w.client.request(
            method, url, headers=kid.parent.h, json={"decision": "approved", "version": 1}
        )
        assert r.status_code == 403, r.text
    assert (await w.client.get(kid.url, headers=_h(w.school))).status_code == 403  # not a parent

    async with owner_engine.begin() as conn:
        await set_context(conn, w.school.id, TEST_USER_ID)
        branch_two = _h(w.school, await _user(conn, "principal", w.school.branch_ids[1]))
        no_class = _h(w.school, await _user(conn, "teacher"))
        role = (
            await conn.execute(
                text("INSERT INTO roles (key, name) VALUES ('looker', 'Looker') RETURNING id")
            )
        ).scalar_one()
        await conn.execute(
            text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " VALUES (:r, 'attendance.view'), (:r, 'academics.manage')"
            ),
            {"r": role},
        )
        looker = _h(w.school, await _user(conn, "looker"))

    assert {i["id"] for i in (await _list(w))["items"]} == {made["id"], theirs["id"]}
    assert [i["id"] for i in (await _list(w, w.s.teacher))["items"]] == [made["id"]]
    assert [i["id"] for i in (await _list(w, branch_two))["items"]] == [theirs["id"]]
    assert (await _list(w, no_class)) | {"today": None} == {
        **{"today": None, "waiting": 0, "items": [], "total": 0, "page": 1, "page_size": 50}
    }
    view = await _list(w, looker)
    assert view["total"] == 2 and not any(i["can_decide"] for i in view["items"])
    assert (await _decide(w, made, h=looker)).status_code == 403
    for h in (branch_two, no_class):
        assert (await _decide(w, made, h=h)).status_code == 404
    assert (await _decide(w, theirs, h=w.s.teacher)).status_code == 404
    assert (await _decide(w, made, h=_h(other.school))).status_code == 404  # other school
    assert (await _decide(w, theirs, h=branch_two)).status_code == 200

    # filter and pages; waiting first whatever their age, and counted whatever the filter
    later = await neighbour.asked(1)
    everything = await _list(w)
    assert [i["id"] for i in everything["items"]] == [made["id"], later["id"], theirs["id"]]
    only = await _list(w, status="approved")
    assert ([i["id"] for i in only["items"]], only["total"], only["waiting"]) == (
        [theirs["id"]],
        1,
        2,
    )
    page = await _list(w, page=2, page_size=2)
    assert (len(page["items"]), page["total"]) == (1, 3)


async def test_withdraw(lv: tuple[World, World]) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    mother = await w.parent(w.s.mine.enrollments[0], phone=False)
    waiting = await kid.asked(-2)
    [seen] = (await kid.mine(by=mother))["items"]
    assert seen["id"] == waiting["id"] and seen["can_withdraw"]
    for _ in range(2):  # safe to repeat
        r = await kid.withdraw(waiting["id"], by=mother)
        assert r.status_code == 200 and r.json()["status"] == "withdrawn", r.text
    r = await _decide(w, waiting, version=2)
    assert r.status_code == 409, r.text
    assert (await _list(w))["waiting"] == 0

    today_one = await kid.asked(0, 1)  # approved, and today is its first day
    approved = (await _decide(w, today_one)).json()
    assert (await kid.withdraw(today_one["id"])).status_code == 200
    r = await _decide(w, approved)  # the school's stale screen
    assert r.status_code == 409, r.text
    assert (await _sheet(w))[kid.id][1] is None

    started = await _past(w, kid.id, -1, 2, "approved")
    r = await kid.withdraw(started)
    assert r.status_code == 409, r.text
    [item] = [i for i in (await kid.mine())["items"] if i["id"] == started]
    assert not item["can_withdraw"]


async def test_after_the_last_day(lv: tuple[World, World]) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    decided = await _past(w, kid.id, -10, -9, "approved")
    open_one = await _past(w, kid.id, -8, -8, "pending")
    ends_today = await _past(w, kid.id, -1, 0, "approved")
    items = {i["id"]: i for i in (await _list(w))["items"]}
    assert [items[i]["can_decide"] for i in (decided, open_one, ends_today)] == [False, True, True]
    r = await _decide(w, items[decided], "rejected", note="no")
    assert r.status_code == 409 and "passed" in r.json()["detail"], r.text
    assert (await _decide(w, items[open_one])).status_code == 200  # a first decision, late
    assert (await _decide(w, items[ends_today], "rejected", note="no")).status_code == 200


async def test_section_change_and_inactive_child(lv: tuple[World, World]) -> None:
    w, _ = lv
    enrollment = w.s.mine.enrollments[0]
    kid = await _kid(w, enrollment)
    made = await kid.asked(0)
    await w.sql(
        "UPDATE enrollments SET section_id = :s, roll_no = 9 WHERE id = :e",
        s=w.s.other.section,
        e=enrollment,
    )
    assert (await _list(w, w.s.teacher))["items"] == []
    assert (await _decide(w, made, h=w.s.teacher)).status_code == 404
    assert (await _list(w))["items"][0]["class_name"] == "G2"
    assert (await _sheet(w, w.s.other))[kid.id] == (None, "pending")

    await w.sql("UPDATE students SET status = 'inactive' WHERE id = :s", s=kid.id)
    mine = await kid.mine()
    assert not mine["can_request"] and mine["earliest"] is None and mine["total"] == 1
    assert not mine["items"][0]["can_withdraw"]
    assert (await kid.ask(5)).status_code == 409
    assert (await kid.withdraw(made["id"])).status_code == 409
    day = await _list(w)
    assert day["waiting"] == 0 and not day["items"][0]["can_decide"]
    assert (await _decide(w, made)).status_code == 409


async def test_session_change(lv: tuple[World, World], owner_engine: AsyncEngine) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    made = await kid.asked(1)
    await w.sql("UPDATE academic_sessions SET is_current = false")
    await w.sql(
        "INSERT INTO academic_sessions (name, starts_on, ends_on, is_current)"
        " VALUES ('next', :s, :e, true)",
        s=w.s.today,
        e=w.s.today + timedelta(days=300),
    )
    async with owner_engine.begin() as conn:
        await set_context(conn, w.school.id, TEST_USER_ID)
        branch_two = _h(w.school, await _user(conn, "principal", w.school.branch_ids[1]))
    # not in the new session yet: the office of the child's branch reads it, nobody decides
    [item] = (await _list(w))["items"]
    assert item["class_name"] is None and not item["can_decide"]
    assert (await _list(w, w.s.teacher))["items"] == []
    assert (await _list(w, branch_two))["items"] == []
    assert (await _decide(w, made)).status_code == 409
    assert not (await kid.mine())["can_request"]
    assert (await kid.ask(2)).status_code == 409
    # promoted: the new section's people decide again
    await w.sql(
        "INSERT INTO enrollments (student_id, session_id, section_id)"
        " SELECT :s, id, :sec FROM academic_sessions WHERE is_current",
        s=kid.id,
        sec=w.s.mine.section,
    )
    assert (await _decide(w, made, h=w.s.teacher)).status_code == 200
    assert (await _sheet(w, day=w.s.today))[kid.id] == (None, None)


async def test_flags_off(lv: tuple[World, World]) -> None:
    w, on = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    made = await kid.asked(0)
    for flag in ("leave_requests", "parent_portal"):
        await w.sql("DELETE FROM feature_flag_tenants WHERE flag_key = :f", f=flag)
        assert (await _sheet(w))[kid.id][1] is None
        for method, url, h in (
            ("GET", kid.url, kid.parent.h),
            ("POST", kid.url, kid.parent.h),
            ("POST", f"{kid.url}/{made['id']}/withdraw", kid.parent.h),
            ("GET", L, _h(w.school)),
            ("PUT", f"{L}/{made['id']}/decision", _h(w.school)),
        ):
            r = await w.client.request(method, url, headers=h, json={})
            assert r.status_code == 403, (flag, method, url, r.text)
        await w.save("P", "P", "P")
        await w.sql(
            "INSERT INTO feature_flag_tenants (tenant_id, flag_key) VALUES (:t, :f)",
            t=w.school.id,
            f=flag,
        )
    assert (await _sheet(w))[kid.id] == ("P", "pending")
    assert (await on.client.get(L, headers=_h(on.school))).status_code == 200
    await w.sql("UPDATE tenant_modules SET enabled = false WHERE module_key = 'attendance'")
    assert (await w.client.get(L, headers=_h(w.school))).status_code == 403
    assert (await w.client.get(kid.url, headers=kid.parent.h)).status_code == 403


async def test_app_role_cannot_rewrite_or_delete(
    lv: tuple[World, World], app_engine: AsyncEngine
) -> None:
    w, other = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    made = await kid.asked(0)
    for sql in (
        "UPDATE student_leave_requests SET reason = 'changed'",
        "UPDATE student_leave_requests SET to_date = to_date + 1",
        "DELETE FROM student_leave_requests",
    ):
        with pytest.raises(DBAPIError, match="permission denied"):
            async with app_engine.begin() as conn:
                await set_context(conn, w.school.id, w.school.user_id)
                await conn.execute(text(sql))
    # another school can neither see it nor hang a request on this child
    async with app_engine.begin() as conn:
        await set_context(conn, other.school.id, other.school.user_id)
        seen = await conn.execute(
            text("SELECT 1 FROM student_leave_requests WHERE id = :i"), {"i": made["id"]}
        )
        assert seen.first() is None
    with pytest.raises(DBAPIError, match="foreign key"):
        async with app_engine.begin() as conn:
            await set_context(conn, other.school.id, other.school.user_id)
            await conn.execute(
                text(
                    "INSERT INTO student_leave_requests (student_id, from_date, to_date, reason)"
                    " VALUES (:s, current_date, current_date, 'sneaky')"
                ),
                {"s": kid.id},
            )


async def test_sheet_of_sixty(lv: tuple[World, World], owner_engine: AsyncEngine) -> None:
    """Load and save with a live request for every child and a long history of old ones."""
    w, _ = lv
    async with owner_engine.begin() as conn:
        await set_context(conn, w.school.id, TEST_USER_ID)
        room = await _room(conn, w.school.branch_ids[0], f"B{uuid4().hex[:4]}", 60)
        await conn.execute(
            text(
                "INSERT INTO student_leave_requests"
                " (student_id, from_date, to_date, reason, status)"
                " SELECT e.student_id, CAST(:today AS date) - n, CAST(:today AS date) - n, 'old',"
                "   'approved'"
                " FROM enrollments e, generate_series(0, 199) n WHERE e.section_id = :s"
            ),
            {"today": w.s.today, "s": room.section},
        )
    url = f"{A}/sections/{room.section}"

    async def timed(i: int) -> tuple[float, float]:
        start = time.perf_counter()
        r = await w.client.get(url, headers=_h(w.school))
        loaded = time.perf_counter()
        assert r.status_code == 200, r.text
        r = await w.client.put(
            url,
            headers=_h(w.school),
            json=_body(w.s.today, room, *["P" if i % 2 else "LV"] * 60),
        )
        assert r.status_code == 200, r.text
        return loaded - start, time.perf_counter() - loaded

    async def medians() -> tuple[float, float]:
        got = [await timed(i) for i in range(10)]
        return statistics.median(g[0] for g in got), statistics.median(g[1] for g in got)

    on = await medians()
    r = await w.client.get(url, headers=_h(w.school))
    assert [s["leave"] for s in r.json()["students"]] == ["approved"] * 60
    await w.sql("DELETE FROM feature_flag_tenants WHERE flag_key = 'leave_requests'")
    off = await medians()
    print(
        f"\n60 children, 12000 requests, median load/save:"
        f" leave on {on[0] * 1000:.0f}/{on[1] * 1000:.0f} ms,"
        f" off {off[0] * 1000:.0f}/{off[1] * 1000:.0f} ms"
    )
    assert on[0] - off[0] < 0.3 and on[1] - off[1] < 0.3


@pytest.mark.parametrize(
    ("staff", "guardian", "own"),
    [
        (("35201-1234567-1", None), ("3520112345671", None), True),
        ((None, "0300-1234567"), (None, "+92 300 1234567"), True),
        (("35201-1234567-1", "03001111111"), ("35201-7654321-1", "03002222222"), False),
        ((None, None), (None, None), False),
        (("", "-"), ("", "n/a"), False),
        ((None, "0"), (None, "0"), False),
        ((None, "00000000000"), (None, "0000-0000000"), False),
    ],
)
async def test_a_teacher_with_a_second_parent_login(
    lv: tuple[World, World],
    staff: tuple[str | None, str | None],
    guardian: tuple[str | None, str | None],
    own: bool,
) -> None:
    w, _ = lv
    student = await w.student(w.s.mine.enrollments[0])
    await w.sql(
        "UPDATE staff SET cnic = :c, phone = :p WHERE user_id = :u",
        c=staff[0],
        p=staff[1],
        u=w.s.teacher_id,
    )
    # the same names as the teacher: a name never counts
    [g] = await w.sql(
        "INSERT INTO guardians (family_id, first_name, relation, cnic, phone)"
        " SELECT family_id, 'Nadia', 'mother', :c, :p FROM students WHERE id = :s RETURNING id",
        c=guardian[0],
        p=guardian[1],
        s=student,
    )
    await w.sql(
        "INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)",
        s=student,
        g=g.id,
    )
    r = await w.client.post(
        f"/api/v1/students/guardians/{g.id}/login", headers=_h(w.school), json={}
    )
    assert r.status_code == 201, r.text
    username = r.json()["login"]["username"]
    [user] = await w.sql(
        "UPDATE users SET must_change_password = false, temp_password_expires_at = NULL"
        " WHERE username = :n RETURNING id",
        n=username,
    )
    assert user.id != w.s.teacher_id
    parent = Parent(_h(w.school, user.id), user.id, Phone.new(), username)
    made = await Kid(w, student, parent).asked(0)

    [item] = (await _list(w, w.s.teacher))["items"]
    assert (item["own_child"], item["can_decide"]) == (own, not own)
    r = await _decide(w, made, h=w.s.teacher)
    if own:
        assert r.status_code == 403, r.text
        assert r.json() == {"detail": "you cannot decide about your own child"}
        assert (await _decide(w, made)).status_code == 200  # a colleague may
    else:
        assert r.status_code == 200, r.text
        assert not r.json()["own_child"]


async def _while_waiting(
    w: World,
    owner: AsyncEngine,
    student: str,
    request: Coroutine[Any, Any, httpx.Response],
    change: str,
) -> httpx.Response:
    """Run `request` while the child's turn is taken, and change something before it gets it."""
    async with owner.begin() as conn:
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
            {"k": f"leave:{student}"},
        )
        task = asyncio.create_task(request)
        await asyncio.sleep(0.7)
        assert not task.done()
        await w.sql(change, s=student)
    return await task


async def test_checked_again_after_waiting(
    lv: tuple[World, World], owner_engine: AsyncEngine
) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    made = await kid.asked(0)
    move = (
        "UPDATE enrollments SET roll_no = 9, section_id ="
        " (SELECT id FROM sections WHERE id <> section_id AND class_id IN"
        "   (SELECT id FROM classes WHERE name = 'G2')) WHERE student_id = :s"
    )
    r = await _while_waiting(w, owner_engine, kid.id, _decide(w, made, h=w.s.teacher), move)
    assert r.status_code == 404, r.text
    r = await _while_waiting(
        w,
        owner_engine,
        kid.id,
        _decide(w, made),
        "UPDATE students SET status = 'inactive' WHERE id = :s",
    )
    assert r.status_code == 409, r.text
    [row] = await w.sql("SELECT status, version FROM student_leave_requests")
    assert (row.status, row.version) == ("pending", 1)

    await w.sql("UPDATE students SET status = 'active' WHERE id = :s", s=kid.id)
    unlink = "DELETE FROM student_guardians WHERE student_id = :s"
    r = await _while_waiting(w, owner_engine, kid.id, kid.ask(5), unlink)
    assert r.status_code == 404, r.text
    other = await w.parent(w.s.mine.enrollments[0], phone=False)
    r = await _while_waiting(w, owner_engine, kid.id, kid.withdraw(made["id"], by=other), unlink)
    assert r.status_code == 404, r.text
    [row] = await w.sql("SELECT status, count(*) OVER () AS n FROM student_leave_requests")
    assert (row.status, row.n) == ("pending", 1)


async def test_numbers_json_cannot_carry(lv: tuple[World, World]) -> None:
    w, _ = lv
    kid = await _kid(w, w.s.mine.enrollments[0])
    made = await kid.asked(0)
    for number in ("NaN", "Infinity", "-Infinity", "1e999"):
        for method, url, h, body in (
            ("POST", kid.url, kid.parent.h, f'{{"from_date":{number},"reason":{number}}}'),
            ("PUT", f"{L}/{made['id']}/decision", _h(w.school), f'{{"version":{number}}}'),
            ("POST", kid.url, kid.parent.h, number),
        ):
            r = await w.client.request(
                method, url, headers={**h, "Content-Type": "application/json"}, content=body
            )
            assert r.status_code == 422, (number, url, r.status_code, r.text)


async def test_waiting_hint_follows_the_child(lv: tuple[World, World]) -> None:
    w, _ = lv
    one = w.s.mine.enrollments[0]
    kid = await _kid(w, one)
    made = await kid.asked(0)
    await w.save("P", "P", "P")
    await w.sql(
        "UPDATE enrollments SET section_id = :s, roll_no = 9 WHERE id = :e",
        s=w.s.other.section,
        e=one,
    )

    async def old_sheet(h: dict[str, str]) -> str | None:
        r = await w.client.get(f"{A}/sections/{w.s.mine.section}", headers=h)
        assert r.status_code == 200, r.text
        [found] = [s for s in r.json()["students"] if s["student_id"] == kid.id]
        leave: str | None = found["leave"]
        return leave

    assert await old_sheet(w.s.teacher) is None  # no longer theirs to see
    assert await old_sheet(_h(w.school)) == "pending"
    assert (await _decide(w, made)).status_code == 200
    assert await old_sheet(w.s.teacher) == "approved"
