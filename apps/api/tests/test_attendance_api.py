"""M3: student attendance (teacher marking, office view, monthly report), plus the module gate."""

import asyncio
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.rbac import grant_role
from app.core.tokens import create_access_token
from tests.conftest import TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

A = "/api/v1/attendance"


@dataclass(frozen=True)
class Room:
    section: str
    enrollments: list[str]


@dataclass(frozen=True)
class Setup:
    school: School
    today: date
    teacher: dict[str, str]  # class teacher of `mine` only
    teacher_id: UUID
    mine: Room
    other: Room  # same branch, no class teacher
    far: Room  # second branch


def _h(school: School, user_id: UUID | None = None) -> dict[str, str]:
    token, _ = create_access_token(user_id or school.user_id, school.id, 0)
    return {"Host": school.host, "Authorization": f"Bearer {token}"}


async def _one(conn: AsyncConnection, sql: str, **params: object) -> Any:
    return (await conn.execute(text(sql), params)).scalar_one()


async def _user(conn: AsyncConnection, role: str, branch: UUID | None = None) -> UUID:
    uid = uuid4()
    await conn.execute(
        text(
            "INSERT INTO users (id, username, password_hash) VALUES (:id, :u, '$argon2id$unused')"
        ),
        {"id": uid, "u": f"{role}-{uid.hex[:8]}"},
    )
    await grant_role(conn, uid, role, branch)
    return uid


async def _room(
    conn: AsyncConnection, branch: UUID, name: str, students: int, teacher: UUID | None = None
) -> Room:
    cls = await _one(
        conn,
        "INSERT INTO classes (branch_id, name) VALUES (:b, :n) RETURNING id",
        b=branch,
        n=name,
    )
    section = await _one(
        conn,
        "INSERT INTO sections (class_id, name, class_teacher_id) VALUES (:c, 'A', :t) RETURNING id",
        c=cls,
        t=teacher,
    )
    family = await _one(
        conn, "INSERT INTO families (family_no) VALUES (:n) RETURNING id", n=f"F-{name}"
    )
    enrollments = []
    for roll in range(1, students + 1):
        student = await _one(
            conn,
            "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
            " VALUES (:b, :no, :f, 'Ali') RETURNING id",
            b=branch,
            no=f"{name}-{roll}",
            f=family,
        )
        enrollment = await _one(
            conn,
            "INSERT INTO enrollments (student_id, session_id, section_id, roll_no)"
            " SELECT :s, id, :sec, :r FROM academic_sessions WHERE is_current RETURNING id",
            s=student,
            sec=section,
            r=roll,
        )
        enrollments.append(str(enrollment))
    return Room(str(section), enrollments)


async def _setup(owner: AsyncEngine, school: School) -> Setup:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled) VALUES (:t, :k, true)"
            ),
            {"t": school.id, "k": "attendance"},
        )
        today: date = await _one(
            conn,
            "SELECT (now() AT TIME ZONE timezone)::date FROM tenants WHERE id = :t",
            t=school.id,
        )
        # keep the session around today, whenever the tests run
        await conn.execute(
            text("UPDATE academic_sessions SET starts_on = :s, ends_on = :e WHERE is_current"),
            {"s": today - timedelta(days=60), "e": today + timedelta(days=60)},
        )
        teacher_id = await _user(conn, "teacher")
        staff = await _one(
            conn,
            "INSERT INTO staff (user_id, branch_id, employee_no, name)"
            " VALUES (:u, :b, 'E1', 'Nadia') RETURNING id",
            u=teacher_id,
            b=school.branch_ids[0],
        )
        mine = await _room(conn, school.branch_ids[0], "G1", 3, staff)
        other = await _room(conn, school.branch_ids[0], "G2", 1)
        far = await _room(conn, school.branch_ids[1], "G3", 1)
    return Setup(school, today, _h(school, teacher_id), teacher_id, mine, other, far)


def _body(day: date, room: Room, *statuses: str) -> dict[str, object]:
    return {
        "date": day.isoformat(),
        "records": [
            {"enrollment_id": e, "status": s}
            for e, s in zip(room.enrollments, statuses, strict=True)
        ],
    }


async def _audit(owner: AsyncEngine, school: School) -> list[tuple[str, str | None, str, UUID]]:
    async with owner.begin() as conn:
        await set_context(conn, school.id)
        rows = await conn.execute(
            text(
                "SELECT action, before ->> 'status', after ->> 'status', actor_user_id"
                " FROM audit_log WHERE table_name = 'student_attendance' ORDER BY at, action"
            )
        )
        return [(r[0], r[1], r[2], r[3]) for r in rows]


async def test_mark_resave_correct_and_report(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"

    day = (await client.get(f"{A}/sections", headers=s.teacher)).json()
    assert day["date"] == day["today"] == s.today.isoformat()
    [row] = day["sections"]  # only the teacher's own section
    assert row["section_id"] == s.mine.section and row["is_class_teacher"] and row["editable"]
    assert (row["student_count"], row["marked"], row["unmarked"]) == (3, False, 3)
    assert row["counts"] == {"P": 0, "A": 0, "L": 0, "LV": 0, "HD": 0}

    sheet = (await client.get(url, headers=s.teacher)).json()
    assert [x["roll_no"] for x in sheet["students"]] == [1, 2, 3]
    assert [x["status"] for x in sheet["students"]] == [None, None, None]
    assert not sheet["marked"] and sheet["editable"]

    body = _body(s.today, s.mine, "P", "A", "P")
    saved = await client.put(url, headers=s.teacher, json=body)
    assert saved.status_code == 200, saved.text
    assert [x["status"] for x in saved.json()["students"]] == ["P", "A", "P"]
    assert (await client.put(url, headers=s.teacher, json=body)).status_code == 200
    # the repeat wrote nothing: still three rows, three audit entries
    assert [x[0] for x in await _audit(owner_engine, s.school)] == ["INSERT"] * 3

    fixed = await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "P", "L", "P"))
    assert fixed.status_code == 200, fixed.text
    log = await _audit(owner_engine, s.school)
    assert len(log) == 4 and log[-1] == ("UPDATE", "A", "L", s.teacher_id)

    [row] = (await client.get(f"{A}/sections", headers=s.teacher)).json()["sections"]
    assert (row["marked"], row["unmarked"]) == (True, 0)
    assert row["counts"] == {"P": 2, "A": 0, "L": 1, "LV": 0, "HD": 0}

    report = await client.get(f"{url}/report", headers=s.teacher)
    assert report.status_code == 200, report.text
    data = report.json()
    assert data["month"] == f"{s.today:%Y-%m}" and data["marked_dates"] == [s.today.isoformat()]
    second = data["students"][1]
    assert second["days"] == {s.today.isoformat(): "L"}
    assert second["totals"] == {"P": 0, "A": 0, "L": 1, "LV": 0, "HD": 0}

    # an unmarked student (other section) has no days and no absences
    blank = (
        await client.get(f"{A}/sections/{s.other.section}/report", headers=_h(s.school))
    ).json()
    assert blank["students"][0]["days"] == {} and blank["students"][0]["totals"]["A"] == 0
    assert blank["marked_dates"] == []
    bad = await client.get(f"{url}/report", headers=s.teacher, params={"month": "2026-13"})
    assert bad.status_code == 422
    later = f"{s.today + timedelta(days=40):%Y-%m}"
    future = await client.get(f"{url}/report", headers=s.teacher, params={"month": later})
    assert future.status_code == 422


async def test_sheet_must_match_enrolled_students(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"
    first, second, third = s.mine.enrollments
    for ids in (
        [first, second],  # one missing
        [first, second, third, third],  # duplicate
        [first, second, s.other.enrollments[0]],  # another section's student
        [first, second, str(uuid4())],  # unknown (same answer for another school's id)
        [first, second, third, s.far.enrollments[0]],  # extra
    ):
        records = [{"enrollment_id": e, "status": "P"} for e in ids]
        r = await client.put(
            url, headers=s.teacher, json={"date": s.today.isoformat(), "records": records}
        )
        assert r.status_code == 422, (ids, r.text)
    bad = await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "P", "P", "X"))
    assert bad.status_code == 422
    assert await _audit(owner_engine, s.school) == []  # nothing was written

    # an inactive student leaves the sheet, but their past records stay in the report
    ok = await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "P", "P", "A"))
    assert ok.status_code == 200
    async with owner_engine.begin() as conn:
        await set_context(conn, s.school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "UPDATE students SET status = 'inactive' WHERE id IN"
                " (SELECT student_id FROM enrollments WHERE id = :e)"
            ),
            {"e": third},
        )
    sheet = (await client.get(url, headers=s.teacher)).json()
    assert [x["enrollment_id"] for x in sheet["students"]] == [first, second]
    report = (await client.get(f"{url}/report", headers=s.teacher)).json()
    assert [x["enrollment_id"] for x in report["students"]] == [first, second, third]


async def test_date_rules(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"
    office = _h(s.school)
    yesterday = s.today - timedelta(days=1)

    async def put(headers: dict[str, str], day: date) -> int:
        return (
            await client.put(url, headers=headers, json=_body(day, s.mine, "P", "P", "P"))
        ).status_code

    assert await put(office, s.today + timedelta(days=1)) == 422
    assert await put(s.teacher, s.today + timedelta(days=1)) == 422
    assert await put(s.teacher, yesterday) == 403
    assert await put(office, yesterday) == 200
    assert await put(office, s.today - timedelta(days=61)) == 422  # before the session

    # a teacher may look at a past day, not change it
    past = await client.get(url, headers=s.teacher, params={"date": yesterday.isoformat()})
    assert past.status_code == 200 and past.json()["marked"] and not past.json()["editable"]
    tomorrow = (s.today + timedelta(days=1)).isoformat()
    for path in (url, f"{A}/sections"):
        r = await client.get(path, headers=office, params={"date": tomorrow})
        assert r.status_code == 422

    # "today" follows the school's timezone, not the server's: these two never share a date
    seen = []
    for zone in ("Etc/GMT+12", "Pacific/Kiritimati"):
        async with owner_engine.begin() as conn:
            await set_context(conn, s.school.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenants SET timezone = :z WHERE id = :t"),
                {"z": zone, "t": s.school.id},
            )
        seen.append((await client.get(f"{A}/sections", headers=office)).json()["today"])
    assert seen[0] < seen[1]


async def test_who_may_see_and_mark(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    s = await _setup(owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        principal = _h(a, await _user(conn, "principal", a.branch_ids[0]))
        accountant = _h(a, await _user(conn, "accountant"))
        unlinked = _h(a, await _user(conn, "teacher"))

    async def ids(headers: dict[str, str]) -> set[str]:
        r = await client.get(f"{A}/sections", headers=headers)
        assert r.status_code == 200, r.text
        return {x["section_id"] for x in r.json()["sections"]}

    assert await ids(_h(a)) == {s.mine.section, s.other.section, s.far.section}
    assert await ids(principal) == {s.mine.section, s.other.section}  # own branch only
    assert await ids(s.teacher) == {s.mine.section}
    assert await ids(unlinked) == set()

    async def codes(headers: dict[str, str], room: Room) -> list[int]:
        url = f"{A}/sections/{room.section}"
        body = _body(s.today, room, *["P"] * len(room.enrollments))
        return [
            (await client.get(url, headers=headers)).status_code,
            (await client.put(url, headers=headers, json=body)).status_code,
            (await client.get(f"{url}/report", headers=headers)).status_code,
        ]

    assert await codes(s.teacher, s.other) == [404, 404, 404]
    assert await codes(s.teacher, s.far) == [404, 404, 404]
    assert await codes(unlinked, s.mine) == [404, 404, 404]
    assert await codes(principal, s.far) == [404, 404, 404]
    assert await codes(principal, s.other) == [200, 200, 200]
    assert await codes(accountant, s.mine) == [403, 403, 403]
    # school B's admin, with the module on, cannot reach school A's section by id
    async with owner_engine.begin() as conn:
        await set_context(conn, b.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled) VALUES (:t, :k, true)"
            ),
            {"t": b.id, "k": "attendance"},
        )
    assert await codes(_h(b), s.mine) == [404, 404, 404]

    # staff moved to another branch lose their old section, even with an all-branches role
    for branch, expected in ((a.branch_ids[1], set()), (a.branch_ids[0], {s.mine.section})):
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(text("UPDATE staff SET branch_id = :b"), {"b": branch})
        assert await ids(s.teacher) == expected

    # an inactive staff record is no longer a class teacher
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("UPDATE staff SET status = 'inactive'"))
    assert await ids(s.teacher) == set()


async def test_module_gate_and_students_off(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    off = await client.get(f"{A}/sections", headers=_h(b))  # no tenant_modules row: off
    assert off.status_code == 403 and off.json()["detail"] == "module not enabled"
    s = await _setup(owner_engine, a)
    url = f"{A}/sections/{s.mine.section}"

    async def switch(module: str, on: bool) -> None:
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenant_modules SET enabled = :on WHERE module_key = :k"),
                {"on": on, "k": module},
            )

    await switch("students", False)  # attendance reads the core tables itself
    ok = await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "P", "P", "P"))
    assert ok.status_code == 200, ok.text
    await switch("attendance", False)
    for r in (
        await client.get(f"{A}/sections", headers=s.teacher),
        await client.get(url, headers=s.teacher),
        await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "A", "A", "A")),
        await client.get(f"{url}/report", headers=s.teacher),
    ):
        assert r.status_code == 403
    assert len(await _audit(owner_engine, a)) == 3  # data kept, nothing changed


async def test_concurrent_saves_neither_duplicate_nor_fail(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"
    sheets = [("P", "P", "P"), ("A", "A", "A")] * 3
    results = await asyncio.gather(
        *(
            client.put(url, headers=s.teacher, json=_body(s.today, s.mine, *statuses))
            for statuses in sheets
        )
    )
    assert [r.status_code for r in results] == [200] * len(sheets)
    final = [x["status"] for x in (await client.get(url, headers=s.teacher)).json()["students"]]
    assert final in (["P", "P", "P"], ["A", "A", "A"])  # one whole sheet wins
    assert [x[0] for x in await _audit(owner_engine, s.school)].count("INSERT") == 3


async def test_mixed_roles_and_other_school_enrollment(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    s = await _setup(owner_engine, a)
    other_school = await _setup(owner_engine, b)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await grant_role(conn, s.teacher_id, "principal", a.branch_ids[1])

    # office rights in the second branch do not widen the class-teacher limit in the first
    r = await client.get(f"{A}/sections", headers=s.teacher)
    assert {x["section_id"] for x in r.json()["sections"]} == {s.mine.section, s.far.section}
    yesterday = s.today - timedelta(days=1)
    for room, expected in ((s.mine, 403), (s.far, 200), (s.other, 404)):
        body = _body(yesterday, room, *["P"] * len(room.enrollments))
        r = await client.put(f"{A}/sections/{room.section}", headers=s.teacher, json=body)
        assert r.status_code == expected, r.text

    # a real enrollment id of another school is refused like an unknown one
    body = _body(s.today, s.mine, "P", "P", "P")
    body["records"][2]["enrollment_id"] = other_school.mine.enrollments[0]  # type: ignore[index]
    r = await client.put(f"{A}/sections/{s.mine.section}", headers=s.teacher, json=body)
    assert r.status_code == 422


async def _move(owner: AsyncEngine, school: School, enrollment: str, to: Room) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE enrollments SET section_id = :s WHERE id = :e"),
            {"s": to.section, "e": enrollment},
        )


async def test_marks_stay_with_their_section_after_a_move(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    office = _h(s.school)
    old, new = f"{A}/sections/{s.mine.section}", f"{A}/sections/{s.other.section}"
    yesterday = s.today - timedelta(days=1)
    moved, resident = s.mine.enrollments[2], s.other.enrollments[0]
    for day, statuses in ((yesterday, ("P", "P", "L")), (s.today, ("P", "P", "A"))):
        r = await client.put(old, headers=office, json=_body(day, s.mine, *statuses))
        assert r.status_code == 200, r.text
    await _move(owner_engine, s.school, moved, s.other)

    async def on(url: str, day: date) -> dict[str, str | None]:
        r = await client.get(url, headers=office, params={"date": day.isoformat()})
        return {x["enrollment_id"]: x["status"] for x in r.json()["students"]}

    assert await on(old, s.today) == dict(zip(s.mine.enrollments, ("P", "P", "A"), strict=True))
    assert await on(new, s.today) == {resident: None}  # already marked today by the old section
    assert (await on(old, yesterday))[moved] == "L"
    assert moved not in await on(new, yesterday)
    later = s.today - timedelta(days=2)  # nobody marked: they show where they are now
    assert moved in await on(new, later) and moved not in await on(old, later)

    # a sheet loaded before the move, or a hand-made request, cannot take the mark over
    def both(status: str) -> dict[str, object]:
        records = [{"enrollment_id": e, "status": status} for e in (resident, moved)]
        return {"date": s.today.isoformat(), "records": records}

    refused = await client.put(new, headers=office, json=both("P"))
    assert refused.status_code == 409, refused.text
    assert (await on(new, s.today))[resident] is None  # nothing was saved
    ok = await client.put(new, headers=office, json=_body(s.today, s.other, "P"))
    assert ok.status_code == 200, ok.text

    day = (await client.get(f"{A}/sections", headers=office)).json()["sections"]
    counts = {x["section_id"]: (x["student_count"], x["counts"]) for x in day}
    assert counts[s.mine.section][0] == 3 and counts[s.mine.section][1]["A"] == 1
    assert counts[s.other.section][0] == 1 and counts[s.other.section][1]["A"] == 0

    # the old section still corrects its own mark
    r = await client.put(old, headers=s.teacher, json=_body(s.today, s.mine, "P", "P", "LV"))
    assert r.status_code == 200, r.text

    async def report(url: str) -> dict[str, dict[str, str]]:
        days: dict[str, dict[str, str]] = {}
        for month in sorted({f"{yesterday:%Y-%m}", f"{s.today:%Y-%m}"}):
            r = await client.get(f"{url}/report", headers=office, params={"month": month})
            for x in r.json()["students"]:
                days.setdefault(x["enrollment_id"], {}).update(x["days"])
        return days

    assert (await report(old))[moved] == {yesterday.isoformat(): "L", s.today.isoformat(): "LV"}
    assert (await report(new))[moved] == {}

    # from the next day on they are the new section's; here: a day only it has marked
    r = await client.put(
        new,
        headers=office,
        json={
            "date": later.isoformat(),
            "records": [{"enrollment_id": e, "status": "P"} for e in (resident, moved)],
        },
    )
    assert r.status_code == 200, r.text
    assert (await report(new))[moved] == {later.isoformat(): "P"}
    assert later.isoformat() not in (await report(old))[moved]


@pytest.mark.parametrize("winner", ["old", "new"])
async def test_transfer_during_a_save_is_refused_not_reported_as_saved(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    winner: str,
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    moved, office = s.mine.enrollments[2], _h(s.school)
    if winner == "old":  # moved already; the old section's mark lands during the new one's save
        await _move(owner_engine, s.school, moved, s.other)
        holder, saver, ids = s.mine, s.other, [*s.other.enrollments, moved]
    else:  # moved and marked by the new section during the old one's save
        holder, saver, ids = s.other, s.mine, list(s.mine.enrollments)
    url = f"{A}/sections/{saver.section}"
    body = {
        "date": s.today.isoformat(),
        "records": [{"enrollment_id": e, "status": "A"} for e in ids],
    }
    async with owner_engine.begin() as conn:
        await set_context(conn, s.school.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE enrollments SET section_id = :s WHERE id = :e"),
            {"s": s.other.section, "e": moved},
        )
        await conn.execute(
            text(
                "INSERT INTO student_attendance"
                " (enrollment_id, section_id, date, status, marked_by, marked_at)"
                " VALUES (:e, :s, :d, 'P', :u, now())"
            ),
            {"e": moved, "s": holder.section, "d": s.today, "u": s.school.user_id},
        )
        save = asyncio.create_task(client.put(url, headers=office, json=body))
        await asyncio.sleep(1)
        assert not save.done()  # waiting for this transaction
    refused = await save
    assert refused.status_code == 409, refused.text
    sheet = (await client.get(url, headers=office)).json()["students"]
    assert {x["status"] for x in sheet} == {None}  # nothing was saved
