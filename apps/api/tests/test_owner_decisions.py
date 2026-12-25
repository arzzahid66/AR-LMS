"""Owner decisions of 2026-12-25 (RULES R11): the students cap warns and never blocks, discount
reasons only for fees.waive / fees.approve in the branch, the absent/late staff report."""

import csv
import io
import json
from datetime import timedelta
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.rbac import grant_role
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _h
from tests.test_fees_api import F, generate, setup_fees
from tests.test_fees_discounts import act, ask, body
from tests.test_staff_attendance import S, _body, _office, _put, _rec
from tests.test_student_import import checked, kid, run

pytestmark = pytest.mark.anyio

USAGE = "/api/v1/students/plan-usage"


async def _sql(owner: AsyncEngine, school: School, sql: str, **params: object) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(text(sql), params)


async def _cap(owner: AsyncEngine, school: School, value: object) -> None:
    await _sql(
        owner,
        school,
        "UPDATE tenant_modules SET limits = CAST(:l AS jsonb) WHERE module_key = 'students'",
        l=json.dumps({} if value is None else {"students_cap": value}),
    )


async def _with_roles(
    owner: AsyncEngine, school: School, *grants: tuple[tuple[str, ...], int | None]
) -> dict[str, str]:
    """A new user with one custom role per (permissions, branch index)."""
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO users (id, username, password_hash)"
                " VALUES (:id, :u, '$argon2id$unused')"
            ),
            {"id": uid, "u": f"u-{uid.hex[:8]}"},
        )
        for permissions, branch in grants:
            key = f"r{uuid4().hex[:10]}"
            role_id = (
                await conn.execute(
                    text("INSERT INTO roles (key, name) VALUES (:k, :k) RETURNING id"), {"k": key}
                )
            ).scalar_one()
            for permission in permissions:
                await conn.execute(
                    text("INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"),
                    {"r": role_id, "p": permission},
                )
            await grant_role(conn, uid, key, None if branch is None else school.branch_ids[branch])
    return _h(school, uid)


async def _usage(client: httpx.AsyncClient, h: dict[str, str]) -> Any:
    r = await client.get(USAGE, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def test_students_cap_warns_and_never_blocks(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    h = a.headers()
    assert await _usage(client, h) == {"cap": None, "active_students": 0, "reached": False}
    await _cap(owner_engine, a, 2)

    async def admit(who: School, name: str, branch: int) -> str:
        r = await client.post(
            "/api/v1/students",
            headers=who.headers(),
            json={
                "first_name": name,
                "branch_id": str(who.branch_ids[branch]),
                "guardians": [{"first_name": "Aslam", "relation": "father"}],
            },
        )
        assert r.status_code == 201, r.text
        return str(r.json()["id"])

    for i in range(3):  # another school's students are never counted
        await admit(b, f"Other{i}", 0)
    first = await admit(a, "One", 0)
    assert await _usage(client, h) == {"cap": 2, "active_students": 1, "reached": False}
    await admit(a, "Two", 1)
    assert await _usage(client, h) == {"cap": 2, "active_students": 2, "reached": True}
    await admit(a, "Three", 0)  # above the cap: still admitted
    assert (await _usage(client, h))["active_students"] == 3

    # a student who left is not counted
    r = await client.put(f"/api/v1/students/{first}/status", headers=h, json={"status": "alumni"})
    assert r.status_code == 200, r.text
    assert (await _usage(client, h))["active_students"] == 2

    # the whole school for an office user of one branch; view only is not the office
    branch_office = await _with_roles(owner_engine, a, (("students.view", "students.manage"), 1))
    assert (await _usage(client, branch_office))["active_students"] == 2
    viewer = await _with_roles(owner_engine, a, (("students.view",), None))
    assert (await client.get(USAGE, headers=viewer)).status_code == 403
    assert (await client.get(USAGE, headers={**h, "Host": b.host})).status_code == 401
    assert await _usage(client, b.headers()) == {
        "cap": None,
        "active_students": 3,
        "reached": False,
    }

    for junk in ("500", -1, 1.5, True):
        await _cap(owner_engine, a, junk)
        assert (await _usage(client, h))["cap"] is None, junk

    # import: two more would take the school from 2 to 4
    await _cap(owner_engine, a, 3)
    report = await checked(client, owner_engine, a, kid("Imp1"), kid("Imp2"))
    assert report["plan"] == {
        "cap": 3,
        "active_students": 2,
        "reached": False,
        "after_import": 4,
        "will_exceed": True,
    }
    await _cap(owner_engine, a, 4)  # exactly at the cap after it: not "past" it
    again = await client.get(f"/api/v1/students/imports/{report['id']}", headers=h)
    assert again.json()["plan"]["will_exceed"] is False
    await _cap(owner_engine, a, 0)
    done = await run(client, a, again.json())
    assert done.status_code == 200, done.text  # over the cap: still imported
    assert done.json()["plan"] is None
    assert (await _usage(client, h))["active_students"] == 4


async def test_discount_reasons_only_for_waive_or_approve_in_the_branch(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school = two_schools[0]
    f = await setup_fees(client, owner_engine, school)
    boss = await _with_roles(owner_engine, school, (("fees.view", "fees.approve"), 0))
    pending = await ask(client, f.h, body(f, f.students[0], value=50, reason="private-why"))
    approved = await act(client, boss, pending["id"], "approve")
    assert approved.status_code == 200, approved.text
    assert approved.json()["reason"] == "private-why"
    assert approved.json()["decision_reason"] == "ok"
    await generate(client, f)  # a challan with the discount line on it
    ended = await act(client, f.h, pending["id"], "end")
    assert ended.json()["end_reason"] == "ok"

    async def seen(h: dict[str, str]) -> tuple[Any, ...]:
        r = await client.get(f"{F}/discounts", headers=h, params={"student_id": f.students[0]})
        assert r.status_code == 200, r.text
        [d] = r.json()["items"]
        assert d["value"] == 50  # the amount stays visible
        return d["reason"], d["decision_reason"], d["end_reason"]

    full = ("private-why", "ok", "ok")
    hidden = (None, None, None)
    assert await seen(f.h) == full
    assert await seen(boss) == full
    waiver = await _with_roles(owner_engine, school, (("fees.view", "fees.waive"), 0))
    assert await seen(waiver) == full
    viewer = await _with_roles(owner_engine, school, (("fees.view", "fees.manage"), None))
    assert await seen(viewer) == hidden
    elsewhere = await _with_roles(
        owner_engine, school, (("fees.view",), 0), (("fees.view", "fees.waive"), 1)
    )
    assert await seen(elsewhere) == hidden
    approver_elsewhere = await _with_roles(
        owner_engine, school, (("fees.view",), None), (("fees.approve",), 1)
    )
    assert await seen(approver_elsewhere) == hidden
    for h in (viewer, elsewhere):  # nowhere else in what they can fetch
        listed = (await client.get(f"{F}/challans", headers=h)).json()["items"]
        [mine] = [c for c in listed if c["student_id"] == f.students[0]]
        paths = (
            "discounts",
            "challans",
            f"challans/{mine['id']}",
            f"reports/fee-list.csv?class_id={f.mine_class}",
            f"reports/month.csv?period={f.period}",
        )
        for path in paths:
            r = await client.get(f"{F}/{path}", headers=h)
            assert r.status_code == 200 and "private-why" not in r.text, (path, r.text)
        detail = (await client.get(f"{F}/challans/{mine['id']}", headers=h)).json()
        assert any(i["adjustment_id"] == pending["id"] for i in detail["items"])


async def test_staff_report_only_absent_or_late(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    o = await _office(owner_engine, two_schools[0])
    day = o.today.replace(day=1) - timedelta(days=2)
    month = f"{day:%Y-%m}"
    await _put(client, o, _body(o, _rec(o.amir, "L"), _rec(o.bina, "P"), day=day, reason="r"))
    await _put(client, o, _body(o, _rec(o.amir, "P"), day=day + timedelta(days=1), reason="r"))
    params = {"branch_id": o.main, "month": month}
    everyone = (await client.get(f"{S}/report", headers=o.h, params=params)).json()
    assert len(everyone["staff"]) > 1
    params_only = {**params, "only_absent_late": "true"}
    r = await client.get(f"{S}/report", headers=o.h, params=params_only)
    assert r.status_code == 200, r.text
    [amir] = r.json()["staff"]
    assert amir["staff_id"] == o.amir
    assert (amir["totals"]["L"], amir["totals"]["P"], len(amir["days"])) == (1, 1, 2)
    assert r.json()["marked_dates"] == everyone["marked_dates"]

    got = await client.get(f"{S}/report.csv", headers=o.h, params=params_only)
    assert got.status_code == 200, got.text
    rows = list(csv.reader(io.StringIO(got.content.decode("utf-8-sig"))))
    assert len(rows) == 2 and "Amir" in rows[1][1]
    full = await client.get(f"{S}/report.csv", headers=o.h, params=params)
    assert len(list(csv.reader(io.StringIO(full.content.decode("utf-8-sig"))))) > 2
