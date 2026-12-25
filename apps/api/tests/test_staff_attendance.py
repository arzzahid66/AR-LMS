"""M3: staff attendance marked by the office (sheet, corrections, report, CSV, shift times)."""

import asyncio
import csv
import io
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _h, _one, _user

pytestmark = pytest.mark.anyio

S = "/api/v1/attendance/staff"


@dataclass(frozen=True)
class Office:
    school: School
    today: date
    h: dict[str, str]  # the school's admin
    main: str  # first branch
    far: str  # second branch
    amir: str  # main, shift 08:00-14:00
    bina: str  # main, no shift
    zed: str  # far branch


async def _sql(owner: AsyncEngine, school: School, sql: str, **params: object) -> Any:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        result = await conn.execute(text(sql), params)
        return result.scalar() if result.returns_rows else None


async def _staff(
    owner: AsyncEngine,
    school: School,
    branch: UUID,
    no: str,
    name: str,
    shift: str | None = None,
    **extra: object,
) -> str:
    start, end = shift.split("-") if shift else (None, None)
    staff_id = await _sql(
        owner,
        school,
        "INSERT INTO staff (branch_id, employee_no, name, shift_start, shift_end, joined_on,"
        " user_id) VALUES (:b, :no, :n, CAST(CAST(:s AS text) AS time),"
        " CAST(CAST(:e AS text) AS time), :j, :u) RETURNING id",
        b=branch,
        no=no,
        n=name,
        s=start,
        e=end,
        j=extra.get("joined_on"),
        u=extra.get("user_id"),
    )
    return str(staff_id)


async def _office(owner: AsyncEngine, school: School) -> Office:
    await _sql(
        owner,
        school,
        "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
        " VALUES (:t, 'attendance', true)",
        t=school.id,
    )
    today: date = await _sql(
        owner,
        school,
        "SELECT (now() AT TIME ZONE timezone)::date FROM tenants WHERE id = :t",
        t=school.id,
    )
    await _sql(
        owner,
        school,
        "UPDATE academic_sessions SET starts_on = :s, ends_on = :e WHERE is_current",
        s=today - timedelta(days=60),
        e=today + timedelta(days=60),
    )
    main, far = school.branch_ids
    amir = await _staff(owner, school, main, "E1", "Amir", "08:00-14:00")
    bina = await _staff(owner, school, main, "E2", "Bina")
    zed = await _staff(owner, school, far, "E3", "Zed")
    return Office(school, today, _h(school), str(main), str(far), amir, bina, zed)


def _rec(staff_id: str, status: str = "P", **extra: object) -> dict[str, object]:
    return {"staff_id": staff_id, "status": status, **extra}


def _body(
    o: Office, *records: dict[str, object], day: date | None = None, **extra: object
) -> dict[str, object]:
    return {
        "branch_id": o.main,
        "date": (day or o.today).isoformat(),
        "records": list(records),
        **extra,
    }


async def _sheet(
    client: httpx.AsyncClient, o: Office, branch: str | None = None, **params: object
) -> dict[str, Any]:
    r = await client.get(
        f"{S}/sheet",
        headers=o.h,
        params={"branch_id": branch or o.main, **{k: str(v) for k, v in params.items()}},
    )
    assert r.status_code == 200, r.text
    return dict(r.json())


def _by_id(sheet: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {row["staff_id"]: row for row in sheet["staff"]}


async def _put(
    client: httpx.AsyncClient, o: Office, body: dict[str, object], status: int = 200
) -> dict[str, Any]:
    r = await client.put(f"{S}/sheet", headers=o.h, json=body)
    assert r.status_code == status, r.text
    return dict(r.json())


async def _audit(owner: AsyncEngine, school: School) -> list[tuple[str, str, str | None]]:
    async with owner.begin() as conn:
        await set_context(conn, school.id)
        rows = await conn.execute(
            text(
                "SELECT action, after ->> 'status', reason FROM audit_log"
                " WHERE table_name = 'staff_attendance' ORDER BY at, action"
            )
        )
        return [(r[0], r[1], r[2]) for r in rows]


async def test_sheet_save_late_worked_and_resave(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    sheet = await _sheet(client, o)
    assert sheet["editable"] and not sheet["reason_required"]
    assert [x["staff_id"] for x in sheet["staff"]] == [o.amir, o.bina]
    assert _by_id(sheet)[o.amir]["shift_start"] == "08:00:00"
    assert all(x["status"] is None and x["version"] is None for x in sheet["staff"])

    body = _body(
        o,
        _rec(o.amir, "L", check_in="08:25", check_out="14:05", note=" bus "),
        _rec(o.bina, check_in="09:30"),
    )
    saved = _by_id(await _put(client, o, body))
    amir, bina = saved[o.amir], saved[o.bina]
    assert (amir["status"], amir["late_minutes"], amir["worked_minutes"]) == ("L", 25, 340)
    assert (amir["note"], amir["version"], amir["marked_by_name"]) == ("bus", 1, "staff")
    # no shift: late is unknown, never guessed; one time only: no worked minutes
    assert (bina["late_minutes"], bina["worked_minutes"]) == (None, None)

    # sending the same again writes nothing, even without versions
    await _put(client, o, body)
    assert len(await _audit(owner_engine, o.school)) == 2

    # early arrival is zero minutes late; a half day has no late minutes
    again = _by_id(
        await _put(client, o, _body(o, _rec(o.amir, check_in="07:50", version=1, note="bus")))
    )
    assert (again[o.amir]["late_minutes"], again[o.amir]["version"]) == (0, 2)
    half = _by_id(await _put(client, o, _body(o, _rec(o.amir, "HD", check_in="11:00", version=2))))
    assert half[o.amir]["late_minutes"] is None


async def test_bad_records_are_refused(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    bad = [
        _body(o, _rec(o.amir, check_in="10:00", check_out="09:59")),
        _body(o, _rec(o.amir, "A", check_in="08:00")),
        _body(o, _rec(o.amir, "LV", check_out="08:00")),
        _body(o, _rec(o.amir, check_in="08:00+05:00")),
        _body(o, _rec(o.amir, "X")),
        _body(o, _rec(o.amir), _rec(o.amir, "A")),
        _body(o, _rec(o.zed)),  # other branch's staff
        _body(o),
        _body(o, _rec(o.amir), day=o.today + timedelta(days=1)),
    ]
    for body in bad:
        await _put(client, o, body, 422)
    future = {"branch_id": o.main, "date": str(o.today + timedelta(days=1))}
    assert (await client.get(f"{S}/sheet", headers=o.h, params=future)).status_code == 422
    assert await _audit(owner_engine, o.school) == []


async def test_teacher_parent_module_and_branch_scope(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    main, far = o.school.branch_ids
    async with owner_engine.begin() as conn:
        await set_context(conn, o.school.id, TEST_USER_ID)
        teacher = await _user(conn, "teacher")
        parent = await _user(conn, "parent")
        far_principal = await _user(conn, "principal", far)

    def calls(h: dict[str, str], branch: str) -> list[Any]:
        params = {"branch_id": branch}
        return [
            client.get(f"{S}/sheet", headers=h, params=params),
            client.put(f"{S}/sheet", headers=h, json=_body(o, _rec(o.amir))),
            client.get(f"{S}/report", headers=h, params=params),
            client.get(f"{S}/report.csv", headers=h, params=params),
            client.get(f"{S}/members/{o.amir}", headers=h),
        ]

    for user in (teacher, parent):
        for call in calls(_h(o.school, user), o.main):
            r = await call
            assert r.status_code == 403, f"{r.request.url}: {r.status_code}"

    scoped = _h(o.school, far_principal)
    for call in calls(scoped, o.main):
        r = await call
        assert r.status_code == 404, f"{r.request.url}: {r.status_code}"
    ok = await client.get(f"{S}/sheet", headers=scoped, params={"branch_id": o.far})
    assert [x["staff_id"] for x in ok.json()["staff"]] == [o.zed] and ok.json()["editable"]

    await _sql(
        owner_engine,
        o.school,
        "UPDATE tenant_modules SET enabled = false WHERE module_key = 'attendance'",
    )
    for call in calls(o.h, o.main):
        assert (await call).status_code == 403


async def test_other_school_sees_and_changes_nothing(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a = await _office(owner_engine, two_schools[0])
    b = await _office(owner_engine, two_schools[1])
    await _put(client, a, _body(a, _rec(a.amir)))

    theirs = {"branch_id": a.main}
    for path in ("sheet", "report", "report.csv"):
        r = await client.get(f"{S}/{path}", headers=b.h, params=theirs)
        assert r.status_code == 404, path
    assert (await client.get(f"{S}/members/{a.amir}", headers=b.h)).status_code == 404
    await _put(client, b, _body(a, _rec(a.amir, "A", version=1)), 404)
    await _put(client, b, _body(b, _rec(a.amir, "A", version=1)), 422)
    # a's token on b's host
    crossed = {**a.h, "Host": b.school.host}
    assert (await client.get(f"{S}/sheet", headers=crossed, params=theirs)).status_code == 401
    assert _by_id(await _sheet(client, a))[a.amir]["status"] == "P"
    assert await _audit(owner_engine, b.school) == []


async def test_two_saves_do_not_overwrite_each_other(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    first, second = await asyncio.gather(
        client.put(f"{S}/sheet", headers=o.h, json=_body(o, _rec(o.amir, "P"))),
        client.put(f"{S}/sheet", headers=o.h, json=_body(o, _rec(o.amir, "A"))),
    )
    assert sorted([first.status_code, second.status_code]) == [200, 409]
    won = "P" if first.status_code == 200 else "A"
    row = _by_id(await _sheet(client, o))[o.amir]
    assert (row["status"], row["version"]) == (won, 1)

    # a stale version refuses the whole request, including the untouched person's new mark
    await _put(client, o, _body(o, _rec(o.amir, "LV", version=1)))
    await _put(client, o, _body(o, _rec(o.bina), _rec(o.amir, "HD", version=1)), 409)
    rows = _by_id(await _sheet(client, o))
    assert (rows[o.amir]["status"], rows[o.bina]["status"]) == ("LV", None)


async def test_past_days_need_the_office_right_and_a_reason(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    yesterday = o.today - timedelta(days=1)
    async with owner_engine.begin() as conn:
        await set_context(conn, o.school.id, TEST_USER_ID)
        role = await _one(
            conn, "INSERT INTO roles (key, name) VALUES ('clerk', 'Clerk') RETURNING id"
        )
        for key in ("staff.view", "staff.manage"):
            await conn.execute(
                text("INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"),
                {"r": role, "p": key},
            )
        clerk = await _user(conn, "clerk")
    h = _h(o.school, clerk)

    # the clerk marks today but not yesterday
    r = await client.put(f"{S}/sheet", headers=h, json=_body(o, _rec(o.amir)))
    assert r.status_code == 200, r.text
    past = _body(o, _rec(o.amir, "A"), day=yesterday, reason="forgot")
    assert (await client.put(f"{S}/sheet", headers=h, json=past)).status_code == 403
    view = await client.get(
        f"{S}/sheet", headers=h, params={"branch_id": o.main, "date": str(yesterday)}
    )
    assert view.status_code == 200 and not view.json()["editable"]

    await _put(client, o, _body(o, _rec(o.amir, "A"), day=yesterday), 422)
    await _put(client, o, _body(o, _rec(o.amir, "A"), day=yesterday, reason="  "), 422)
    await _put(client, o, past)
    await _put(
        client, o, _body(o, _rec(o.amir, "LV", version=1), day=yesterday, reason="was on leave")
    )
    assert (await _audit(owner_engine, o.school))[-2:] == [
        ("INSERT", "A", "forgot"),
        ("UPDATE", "LV", "was on leave"),
    ]
    too_old = o.today - timedelta(days=61)
    await _put(client, o, _body(o, _rec(o.amir), day=too_old, reason="x"), 422)


async def test_joined_left_and_moved_staff_and_report_totals(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    # two days inside one month, whenever the tests run
    d1 = o.today.replace(day=1) - timedelta(days=2)
    d2 = d1 + timedelta(days=1)
    month = f"{d1:%Y-%m}"
    newer = await _staff(owner_engine, o.school, o.school.branch_ids[0], "E4", "Noor", joined_on=d2)
    assert newer not in _by_id(await _sheet(client, o, date=d1))
    assert newer in _by_id(await _sheet(client, o, date=d2))
    await _put(client, o, _body(o, _rec(newer), day=d1, reason="r"), 422)

    await _put(
        client, o, _body(o, _rec(o.amir, "L", check_in="08:10"), _rec(o.bina), day=d1, reason="r")
    )
    await _put(
        client,
        o,
        _body(o, _rec(o.amir, "L", check_in="08:05"), _rec(newer, "A"), day=d2, reason="r"),
    )
    await _sql(
        owner_engine, o.school, "UPDATE staff SET status = 'inactive' WHERE id = :i", i=o.bina
    )

    # who left is off other days' sheets but stays on the day they were marked
    assert o.bina not in _by_id(await _sheet(client, o, date=d2))
    old = _by_id(await _sheet(client, o, date=d1))[o.bina]
    assert old["status"] == "P" and not old["active"]

    r = await client.get(f"{S}/report", headers=o.h, params={"branch_id": o.main, "month": month})
    assert r.status_code == 200, r.text
    report = r.json()
    assert report["marked_dates"] == [str(d1), str(d2)]
    people = {p["staff_id"]: p for p in report["staff"]}
    assert set(people) == {o.amir, o.bina, newer}
    assert people[o.amir]["totals"] == {
        "P": 0, "A": 0, "L": 2, "LV": 0, "HD": 0, "unmarked": 0, "late_minutes": 15,
    }  # fmt: skip
    assert people[o.bina]["totals"]["P"] == 1 and people[o.bina]["totals"]["unmarked"] == 0
    assert people[newer]["totals"]["A"] == 1 and people[newer]["totals"]["unmarked"] == 0

    # moving branch keeps the old record there; the new branch does not offer that day again
    await _sql(
        owner_engine,
        o.school,
        "UPDATE staff SET branch_id = :b WHERE id = :i",
        b=o.school.branch_ids[1],
        i=o.amir,
    )
    assert o.amir in _by_id(await _sheet(client, o, date=d1))
    assert o.amir not in _by_id(await _sheet(client, o, o.far, date=d1))
    moved = {**_body(o, _rec(o.amir, "A"), day=d1, reason="r"), "branch_id": o.far}
    await _put(client, o, moved, 422)
    one = await client.get(f"{S}/members/{o.amir}", headers=o.h, params={"month": month})
    data = one.json()
    assert [d["date"] for d in data["days"]] == [str(d1), str(d2)]
    assert data["totals"]["late_minutes"] == 15 and data["unmarked_dates"] == []
    assert data["days"][0]["marked_by_name"] == "staff" and not data["days"][0]["self_marked"]
    assert one.headers["cache-control"] == "no-store"

    # nothing marked for Zed; the far branch sheet was never used, so nothing is "unmarked"
    zed = await client.get(f"{S}/members/{o.zed}", headers=o.h, params={"month": month})
    assert zed.json()["days"] == [] and zed.json()["totals"]["unmarked"] == 0
    ahead = (o.today.replace(day=1) + timedelta(days=32)).strftime("%Y-%m")
    for path in (f"report?branch_id={o.main}&month={ahead}", f"members/{o.zed}?month={ahead}"):
        assert (await client.get(f"{S}/{path}", headers=o.h)).status_code == 422


async def test_unmarked_self_mark_and_safe_csv(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    evil = await _staff(
        owner_engine,
        o.school,
        o.school.branch_ids[0],
        "E9",
        '=HYPERLINK("x")',
        user_id=o.school.user_id,
    )
    rows = _by_id(await _sheet(client, o))
    assert rows[evil]["is_self"] and not rows[o.amir]["is_self"]
    await _put(client, o, _body(o, _rec(evil), _rec(o.amir)))

    r = await client.get(f"{S}/report.csv", headers=o.h, params={"branch_id": o.main})
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "text/csv; charset=utf-8"
    assert r.headers["cache-control"] == "no-store"
    assert f"staff-attendance-{o.today:%Y-%m}.csv" in r.headers["content-disposition"]
    lines = list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"), newline="")))
    by_no = {line[0]: line for line in lines[1:]}
    # the marker is this person, so their name shows twice, neutralised both times
    assert by_no["E9"][1] == by_no["E9"][12] == '\'=HYPERLINK("x")'
    assert by_no["E9"][11] == "1" and by_no["E1"][11] == "0"
    assert by_no["E2"][4:11] == ["0", "0", "0", "0", "0", "1", "0"]


async def test_later_shift_change_keeps_history(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    await _put(client, o, _body(o, _rec(o.amir, "L", check_in="08:30"), _rec(o.bina)))
    r = await client.patch(
        f"/api/v1/students/staff/{o.amir}", headers=o.h, json={"shift_start": "09:00"}
    )
    assert r.status_code == 200, r.text
    assert (r.json()["shift_start"], r.json()["shift_end"]) == ("09:00:00", "14:00:00")
    await client.patch(
        f"/api/v1/students/staff/{o.bina}", headers=o.h, json={"shift_start": "09:00"}
    )

    rows = _by_id(await _sheet(client, o))
    assert (rows[o.amir]["shift_start"], rows[o.amir]["late_minutes"]) == ("08:00:00", 30)
    # a correction is still measured against the shift the record was made with
    fixed = _by_id(
        await _put(
            client,
            o,
            _body(
                o,
                _rec(o.amir, "L", check_in="08:45", version=1),
                _rec(o.bina, check_in="09:30", version=1),
            ),
        )
    )
    assert fixed[o.amir]["late_minutes"] == 45 and fixed[o.bina]["late_minutes"] is None


async def test_staff_shift_times_are_validated(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    url = "/api/v1/students/staff"
    made = await client.post(
        url,
        headers=o.h,
        json={"branch_id": o.main, "name": "Gul", "shift_start": "07:30", "shift_end": "13:00"},
    )
    assert made.status_code == 201, made.text
    assert made.json()["shift_start"] == "07:30:00"
    listed = (await client.get(url, headers=o.h, params={"q": "Gul"})).json()["items"]
    assert listed[0]["shift_end"] == "13:00:00"
    for patch in ({"shift_end": "07:30"}, {"shift_start": "13:00"}):
        r = await client.patch(f"{url}/{made.json()['id']}", headers=o.h, json=patch)
        assert r.status_code == 422, r.text
    cleared = await client.patch(
        f"{url}/{made.json()['id']}", headers=o.h, json={"shift_start": None}
    )
    assert cleared.status_code == 200 and cleared.json()["shift_start"] is None


async def test_today_is_the_schools_date(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])

    async def zone(name: str) -> date:
        await _sql(
            owner_engine,
            o.school,
            "UPDATE tenants SET timezone = :z WHERE id = :t",
            z=name,
            t=o.school.id,
        )
        return date.fromisoformat((await _sheet(client, o))["today"])

    # UTC+14 and UTC-12 are always on different dates, at midnight and at any other time
    behind = await zone("Etc/GMT+12")
    ahead = await zone("Etc/GMT-14")
    assert ahead > behind
    await _put(client, o, _body(o, _rec(o.amir), day=ahead))
    await zone("Etc/GMT+12")
    await _put(client, o, _body(o, _rec(o.bina), day=ahead), 422)
    assert (await _sheet(client, o))["date"] == str(behind)


async def test_self_mark_survives_unlinking_the_login(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    mine = await _staff(
        owner_engine,
        o.school,
        o.school.branch_ids[0],
        "E9",
        "Me",
        user_id=o.school.user_id,
    )

    async def seen() -> tuple[bool, str]:
        report = await client.get(f"{S}/report", headers=o.h, params={"branch_id": o.main})
        person = next(p for p in report.json()["staff"] if p["staff_id"] == mine)
        line = person["days"][str(o.today)]
        month = await client.get(f"{S}/members/{mine}", headers=o.h)
        assert month.json()["days"][0]["self_marked"] == line["self_marked"]
        csv_file = await client.get(f"{S}/report.csv", headers=o.h, params={"branch_id": o.main})
        row = next(x for x in csv.reader(io.StringIO(csv_file.text)) if x[0] == "E9")
        assert row[11] == str(int(line["self_marked"]))
        return line["self_marked"], line["marked_by_name"]

    await _put(client, o, _body(o, _rec(mine), _rec(o.amir)))
    assert await seen() == (True, "Me")
    unlinked = await client.patch(
        f"/api/v1/students/staff/{mine}", headers=o.h, json={"user_id": None}
    )
    assert unlinked.status_code == 200, unlinked.text
    assert await seen() == (True, "staff")
    # nor does editing the mark again wash it off
    await _put(client, o, _body(o, _rec(mine, note="x", version=1)))
    assert await seen() == (True, "staff")

    # nor does unlinking first, marking, and linking again
    await _sql(owner_engine, o.school, "UPDATE staff_attendance SET self_marked = false")
    assert await seen() == (False, "staff")
    linked = await client.patch(
        f"/api/v1/students/staff/{mine}", headers=o.h, json={"user_id": str(o.school.user_id)}
    )
    assert linked.status_code == 200, linked.text
    assert await seen() == (True, "Me")


async def test_editable_agrees_with_the_save_around_the_session(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    start, end = o.today - timedelta(days=30), o.today - timedelta(days=5)
    await _sql(
        owner_engine,
        o.school,
        "UPDATE academic_sessions SET starts_on = :s, ends_on = :e WHERE is_current",
        s=start,
        e=end,
    )

    async def check(day: date, status: int) -> None:
        assert (await _sheet(client, o, date=day))["editable"] == (status == 200), day
        await _put(client, o, _body(o, _rec(o.amir), day=day, reason="r"), status)

    await check(start - timedelta(days=1), 422)
    await check(start, 200)
    await check(end + timedelta(days=1), 200)  # between sessions
    await check(o.today - timedelta(days=1), 200)
    await check(o.today, 200)

    await _sql(owner_engine, o.school, "UPDATE academic_sessions SET is_current = false")
    assert not (await _sheet(client, o, date=start))["editable"]
    await _put(client, o, _body(o, _rec(o.bina), day=start, reason="r"), 409)
    assert (await _sheet(client, o))["editable"]  # today needs no session
    await _put(client, o, _body(o, _rec(o.bina)))


async def test_nul_text_no_store_and_view_needed_to_save(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    for body in (
        _body(o, _rec(o.amir, note="a\x00b")),
        _body(o, _rec(o.amir), reason="a\x00b"),
    ):
        await _put(client, o, body, 422)
    assert await _audit(owner_engine, o.school) == []

    params = {"branch_id": o.main}
    saved = await client.put(f"{S}/sheet", headers=o.h, json=_body(o, _rec(o.amir)))
    for response in (
        saved,
        await client.get(f"{S}/sheet", headers=o.h, params=params),
        await client.get(f"{S}/report", headers=o.h, params=params),
        await client.get(f"{S}/report.csv", headers=o.h, params=params),
        await client.get(f"{S}/members/{o.amir}", headers=o.h),
    ):
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store", response.url

    async with owner_engine.begin() as conn:
        await set_context(conn, o.school.id, TEST_USER_ID)
        role = await _one(
            conn, "INSERT INTO roles (key, name) VALUES ('writer', 'Writer') RETURNING id"
        )
        await conn.execute(
            text(
                "INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, 'staff.manage')"
            ),
            {"r": role},
        )
        writer = await _user(conn, "writer")
    r = await client.put(f"{S}/sheet", headers=_h(o.school, writer), json=_body(o, _rec(o.bina)))
    assert r.status_code == 403, r.text


async def test_app_role_cannot_rewrite_who_or_when(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    o = await _office(owner_engine, two_schools[0])
    await _put(client, o, _body(o, _rec(o.amir)))
    for column in ("staff_id", "date", "branch_id", "shift_start", "shift_end", "source"):
        with pytest.raises(DBAPIError, match="permission denied"):
            async with app_engine.begin() as conn:
                await set_context(conn, o.school.id, TEST_USER_ID)
                await conn.execute(
                    text(f"UPDATE staff_attendance SET {column} = {column}")  # noqa: S608
                )
