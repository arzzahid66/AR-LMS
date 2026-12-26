"""A parent's read-only views of attendance and fees (handoff m5-parent-views): two schools with
the same names and phones, two branches, two guardians in one family with different links."""

import asyncio
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.fees import pdf_render
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _body, _h, _user
from tests.test_fees_api import TUITION, F, Fees, generate, pay, setup_fees
from tests.test_fees_discounts import ask, set_limit
from tests.test_fees_discounts import body as discount
from tests.test_fees_pdf import printed, visible
from tests.test_parent_logins import schools

__all__ = ["printed", "schools"]  # fixtures
pytestmark = pytest.mark.anyio

P = "/api/v1/parent/children"
A = "/api/v1/attendance"


@dataclass
class World:
    f: Fees
    father: dict[str, str]  # parent: students[0], students[1] and the other branch's child
    mother: dict[str, str]  # parent: students[0] only
    father_id: UUID
    father_guardian: UUID

    @property
    def child(self) -> str:
        return self.f.students[0]


async def _sql(owner: AsyncEngine, school: School, sql: str, **params: object) -> Any:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        result = await conn.execute(text(sql), params)
        return result.scalar_one_or_none() if result.returns_rows else None


async def _parent(
    owner: AsyncEngine, school: School, family_of: str, children: list[str]
) -> tuple[dict[str, str], UUID, UUID]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        uid = await _user(conn, "parent")
        guardian = (
            await conn.execute(
                text(
                    "INSERT INTO guardians (family_id, user_id, first_name, relation, phone)"
                    " SELECT family_id, :u, 'Aslam', 'father', '0300-1234567' FROM students"
                    " WHERE id = :s RETURNING id"
                ),
                {"u": uid, "s": family_of},
            )
        ).scalar_one()
        for child in children:
            await conn.execute(
                text("INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)"),
                {"s": child, "g": guardian},
            )
    return _h(school, uid), uid, guardian


async def _world(client: httpx.AsyncClient, owner: AsyncEngine, school: School) -> World:
    f = await setup_fees(client, owner, school)
    one, two = f.students[0], f.students[1]
    father, father_id, guardian = await _parent(owner, school, one, [one, two, f.far_student])
    mother, _, _ = await _parent(owner, school, one, [one])
    return World(f, father, mother, father_id, guardian)


def _urls(child: str, challan: str) -> list[str]:
    return [
        f"{P}/{child}/attendance/today",
        f"{P}/{child}/attendance",
        f"{P}/{child}/fees",
        f"{P}/{child}/challans",
        f"{P}/{child}/challans/{challan}",
        f"{P}/{child}/challans/{challan}/pdf",
        f"{P}/{child}/payments",
    ]


async def _get(client: httpx.AsyncClient, url: str, h: dict[str, str], **params: Any) -> Any:
    r = await client.get(url, headers=h, params=params)
    assert r.status_code == 200, f"{url}: {r.status_code} {r.text}"
    assert r.headers["cache-control"] == "no-store", url
    return r.json()


async def _codes(client: httpx.AsyncClient, urls: list[str], h: dict[str, str]) -> set[int]:
    return {(await client.get(u, headers=h)).status_code for u in urls}


async def _challan_ids(client: httpx.AsyncClient, f: Fees) -> dict[tuple[str, str], str]:
    items = (await client.get(f"{F}/challans", headers=f.h)).json()["items"]
    return {(c["student_id"], c["period"]): c["id"] for c in items if c["status"] != "void"}


async def test_only_own_children(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    schools: tuple[School, School],
    printed: list[str],
) -> None:
    a, b = schools
    w = await _world(client, owner_engine, a)
    other = await _world(client, owner_engine, b)  # same names, phone, admission numbers
    f = w.f
    await generate(client, f)
    await generate(client, f, class_id=f.far_class)
    await generate(client, other.f)
    ids = await _challan_ids(client, f)
    one, two, three = f.students
    c_one, c_two = ids[(one, f.period)], ids[(two, f.period)]
    c_three, c_far = ids[(three, f.period)], ids[(f.far_student, f.period)]

    for h in (w.father, w.mother):
        assert await _codes(client, _urls(one, c_one), h) == {200}
    assert await _codes(client, _urls(two, c_two), w.father) == {200}
    assert await _codes(client, _urls(f.far_student, c_far), w.father) == {200}  # other branch
    # an unlinked sibling, the other guardian's children, another school's child, nobody
    assert await _codes(client, _urls(three, c_three), w.father) == {404}
    assert await _codes(client, _urls(two, c_two), w.mother) == {404}
    assert await _codes(client, _urls(f.far_student, c_far), w.mother) == {404}
    assert await _codes(client, _urls(other.child, c_one), w.father) == {404}
    assert await _codes(client, _urls(str(uuid4()), c_one), w.father) == {404}
    assert await _codes(client, _urls(one, c_one), other.father) == {404}
    # another child's challan under an own child (and under a linked sibling)
    for child, challan in ((one, c_three), (one, c_two)):
        for url in (f"{P}/{child}/challans/{challan}", f"{P}/{child}/challans/{challan}/pdf"):
            assert (await client.get(url, headers=w.father)).status_code == 404, url
    # office users and another school's host
    assert await _codes(client, _urls(one, c_one), f.h) == {403}
    assert await _codes(client, _urls(one, c_one), {**w.father, "Host": b.host}) == {401}
    assert await _codes(client, _urls(one, c_one), {"Host": a.host}) == {401}

    # the link removed: gone on the very next request, the other guardian keeps the child
    await _sql(
        owner_engine,
        a,
        "DELETE FROM student_guardians WHERE guardian_id = :g AND student_id = :s",
        g=w.father_guardian,
        s=one,
    )
    assert await _codes(client, _urls(one, c_one), w.father) == {404}
    assert await _codes(client, _urls(one, c_one), w.mother) == {200}


async def test_fees_equal_the_office_and_say_no_more(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    schools: tuple[School, School],
    printed: list[str],
) -> None:
    """A discount, previous balances, a part payment, a reversed payment and a voided month."""
    w = await _world(client, owner_engine, schools[0])
    f, child = w.f, w.child
    await set_limit(client, owner_engine, f, 20)
    await ask(client, f.h, discount(f, child, value=10, first_period=f.month(3)))
    for back in (3, 2, 1):
        await generate(client, f, period=f.month(back))
    void = (await _challan_ids(client, f))[(child, f.month(1))]
    r = await client.post(
        f"{F}/challans/{void}/void", headers=f.h, json={"reason": "secret-void-reason"}
    )
    assert r.status_code == 200, r.text
    await generate(client, f)
    kept = await pay(client, f, child, TUITION)
    wrong = await pay(client, f, child, 100_000)
    r = await client.post(
        f"{F}/payments/{wrong['id']}/reverse",
        headers=f.h,
        json={"reason": "secret-reversal-reason"},
    )
    assert r.status_code == 201, r.text

    office = (await client.get(f"{F}/students/{child}", headers=f.h)).json()
    fees = await _get(client, f"{P}/{child}/fees", w.father)
    assert fees["due_minor"] == office["balance_minor"] > 0
    assert fees["overdue_minor"] == office["overdue_minor"] == 0
    assert fees["next_due_date"] == (f.today + timedelta(days=10)).isoformat()

    listed = await _get(client, f"{P}/{child}/challans", w.father)
    live = [c for c in office["challans"] if c["status"] != "void"]
    keys = ("id", "period", "total_minor", "paid_minor", "balance_minor", "status", "due_date")
    assert [[c[k] for k in keys] for c in listed["items"]] == [[c[k] for k in keys] for c in live]
    assert listed["total"] == 3 and void not in [c["id"] for c in listed["items"]]
    assert sum(c["balance_minor"] for c in listed["items"]) == fees["due_minor"]
    paged = await _get(client, f"{P}/{child}/challans", w.father, page=2, page_size=2)
    assert paged["total"] == 3 and [c["id"] for c in paged["items"]] == [listed["items"][2]["id"]]

    latest = listed["items"][0]["id"]
    detail = await _get(client, f"{P}/{child}/challans/{latest}", w.father)
    at_office = (await client.get(f"{F}/challans/{latest}", headers=f.h)).json()
    for key in ("total_minor", "paid_minor", "balance_minor", "previous_balance_minor"):
        assert detail[key] == at_office[key], key
    assert detail["payable_minor"] == detail["balance_minor"] + detail["previous_balance_minor"]
    assert (
        sum(p["balance_minor"] for p in detail["previous_balances"])
        == (detail["previous_balance_minor"])
    )
    assert detail["previous_balance_minor"] > 0
    assert sum(i["amount_minor"] for i in detail["items"]) == detail["total_minor"]
    assert [i["amount_minor"] for i in detail["items"] if i["is_discount"]] == [-TUITION // 10]
    assert (await client.get(f"{P}/{child}/challans/{void}", headers=w.father)).status_code == 404
    pdf = await client.get(f"{P}/{child}/challans/{void}/pdf", headers=w.father)
    assert pdf.status_code == 404 and not printed

    payments = await _get(client, f"{P}/{child}/payments", w.father)
    assert [(p["receipt_no"], p["amount_minor"], p["reversed"]) for p in payments["items"]] == [
        (wrong["receipt_no"], 100_000, True),
        (kept["receipt_no"], TUITION, False),
    ]
    assert payments["total"] == 2  # the reversing entry is not a payment of its own
    assert sum(p["amount_minor"] for p in payments["items"] if not p["reversed"]) == sum(
        c["paid_minor"] for c in listed["items"]
    )
    past_end = await _get(client, f"{P}/{child}/payments", w.father, page=9)
    assert past_end["items"] == [] and past_end["total"] == 2
    oldest = listed["items"][-1]["id"]
    into = (await _get(client, f"{P}/{child}/challans/{oldest}", w.father))["payments"]
    assert [p["amount_minor"] for p in into if not p["reversed"]] == [
        listed["items"][-1]["paid_minor"]
    ]

    everything = str([fees, listed, detail, payments, into])
    for hidden in (
        "secret-",
        "sibling",
        "received_by",
        "reason",
        "reference",
        "adjustment",
        "staff",
    ):
        assert hidden not in everything, hidden

    r = await client.get(f"{P}/{child}/challans/{latest}/pdf", headers=w.father)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    words = visible(printed[-1])
    assert "Discount: Tuition" in words and "secret" not in words and "sibling" not in words

    # past the due date (only the owner role can move it): overdue, as at the office
    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        await conn.execute(text("ALTER TABLE fee_challans DISABLE TRIGGER fee_challan_guard"))
        await conn.execute(
            text("UPDATE fee_challans SET issue_date = :d, due_date = :d"),
            {"d": f.today - timedelta(days=1)},
        )
        await conn.execute(text("ALTER TABLE fee_challans ENABLE TRIGGER fee_challan_guard"))
    late = await _get(client, f"{P}/{child}/fees", w.father)
    office = (await client.get(f"{F}/students/{child}", headers=f.h)).json()
    assert late["overdue_minor"] == office["overdue_minor"] == office["balance_minor"]
    assert late["next_due_date"] is None

    # a child who left keeps the history
    await _sql(owner_engine, f.school, "UPDATE students SET status = 'alumni'")
    assert await _get(client, f"{P}/{child}/challans", w.father) != []
    assert (await _get(client, f"{P}/{child}/fees", w.father))["due_minor"] == late["due_minor"]


async def test_attendance_month_equals_the_report(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    w = await _world(client, owner_engine, schools[0])
    f, child = w.f, w.child
    url = f"{P}/{child}/attendance"
    assert await _get(client, f"{url}/today", w.father) == {
        "date": f.today.isoformat(),
        "status": None,
    }
    # up to three days of this month, and one in the month before
    days = [d for i in (4, 2, 0) if (d := f.today - timedelta(days=i)).month == f.today.month]
    earlier = f.today.replace(day=1) - timedelta(days=1)
    for day, status in zip([earlier, *days], ["A", "L", "LV", "P"][-len(days) - 1 :], strict=True):
        r = await client.put(
            f"{A}/sections/{f.mine.section}",
            headers=f.h,
            json=_body(day, f.mine, status, "A", "A"),
        )
        assert r.status_code == 200, r.text

    async def report(section: str, month: str) -> dict[str, Any]:
        got = await client.get(f"{A}/sections/{section}/report?month={month}", headers=f.h)
        [mine] = [s for s in got.json()["students"] if s["student_id"] == child]
        return mine  # type: ignore[no-any-return]

    for month in (f.period, f"{earlier:%Y-%m}"):
        got = await _get(client, url, w.father, month=month)
        office = await report(f.mine.section, month)
        assert got["days"] == office["days"] and got["totals"] == office["totals"]
    now = await _get(client, url, w.father)
    assert now["month"] == now["last_month"] == f.period and now["today"] == f.today.isoformat()
    assert set(now["days"]) == {d.isoformat() for d in days}  # unmarked days are not there
    assert now["totals"]["A"] == 0
    today = await _get(client, f"{url}/today", w.father)
    assert today["status"] == "P"

    # moved to another section: the marks of both are still the child's
    section = await _sql(
        owner_engine,
        f.school,
        "INSERT INTO sections (class_id, name) VALUES (:c, 'B') RETURNING id",
        c=f.mine_class,
    )
    await _sql(
        owner_engine,
        f.school,
        "UPDATE enrollments SET section_id = :s WHERE id = :e",
        s=section,
        e=f.mine.enrollments[0],
    )
    assert (await _get(client, url, w.father))["days"] == now["days"]

    for month, code in (
        (f.month(-1), 422),  # the future
        (f"{f.today - timedelta(days=260):%Y-%m}", 422),  # before the session
        ("2026-13", 422),
        (now["first_month"], 200),
    ):
        r = await client.get(url, headers=w.father, params={"month": month})
        assert r.status_code == code, month
    await _sql(owner_engine, f.school, "UPDATE students SET status = 'alumni'")
    assert (await _get(client, url, w.father))["days"] == now["days"]
    await _sql(owner_engine, f.school, "UPDATE academic_sessions SET is_current = false")
    assert (await client.get(url, headers=w.father)).status_code == 409
    assert (await _get(client, f"{url}/today", w.father))["status"] is None


async def test_today_is_the_schools_day(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    """The two ends of the world are always on different dates, so one of them is not the
    server's (the same rule that puts Asia/Karachi on the next day from 19:00 UTC)."""
    w = await _world(client, owner_engine, schools[0])
    f = w.f
    seen = set()
    for zone in ("Etc/GMT-14", "Etc/GMT+12"):
        await _sql(
            owner_engine,
            f.school,
            "UPDATE tenants SET timezone = :z WHERE id = :t",
            z=zone,
            t=f.school.id,
        )
        before = datetime.now(ZoneInfo(zone)).date()
        today = (await _get(client, f"{P}/{w.child}/attendance/today", w.father))["date"]
        fees = (await _get(client, f"{P}/{w.child}/fees", w.father))["today"]
        month = (await _get(client, f"{P}/{w.child}/attendance", w.father))["today"]
        after = datetime.now(ZoneInfo(zone)).date()
        assert today == fees == month and today in (before.isoformat(), after.isoformat())
        seen.add(today)
    assert len(seen) == 2


async def test_flag_and_modules_off(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    school = schools[0]
    w = await _world(client, owner_engine, school)
    await generate(client, w.f)
    challan = (await _challan_ids(client, w.f))[(w.child, w.f.period)]
    urls = _urls(w.child, challan)
    attendance, fees = urls[:2], urls[2:5] + urls[6:]

    async def switch(module: str, on: bool) -> None:
        await _sql(
            owner_engine,
            school,
            "UPDATE tenant_modules SET enabled = :on WHERE module_key = :k",
            on=on,
            k=module,
        )

    await switch("attendance", False)
    assert await _codes(client, attendance, w.father) == {403}
    assert await _codes(client, fees, w.father) == {200}
    await switch("attendance", True)
    await switch("fees", False)
    assert await _codes(client, [*fees, urls[5]], w.father) == {403}
    assert await _codes(client, attendance, w.father) == {200}
    await switch("fees", True)
    await switch("students", False)  # each part needs only its own module
    assert await _codes(client, attendance + fees, w.father) == {200}
    await switch("students", True)
    await _sql(owner_engine, school, "DELETE FROM feature_flag_tenants")
    assert await _codes(client, urls, w.father) == {403}


async def _places_taken(school: UUID, n: int) -> None:
    for _ in range(1000):
        if pdf_render.PARENT.schools[school] >= n:
            return
        await asyncio.sleep(0.01)
    raise AssertionError("the request never took its place")


async def test_parent_pdfs_never_hold_up_the_office(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, b = schools
    w = await _world(client, owner_engine, a)
    other = await _world(client, owner_engine, b)
    await generate(client, w.f)
    await generate(client, other.f)
    challan = (await _challan_ids(client, w.f))[(w.child, w.f.period)]
    theirs = (await _challan_ids(client, other.f))[(other.child, other.f.period)]
    url = f"{P}/{w.child}/challans/{challan}/pdf"
    busy, started = threading.Event(), threading.Event()

    def fake(lane: pdf_render.Lane, html: str, logo: object = None, copies: bool = False) -> bytes:
        if lane is pdf_render.PARENT:
            started.set()
            busy.wait(20)
        return b"%PDF-fake"

    monkeypatch.setattr(pdf_render, "write_pdf", fake)
    first = asyncio.create_task(client.get(url, headers=w.father))
    try:
        assert await asyncio.to_thread(started.wait, 10)
        again = await client.get(url, headers=w.father)
        assert again.status_code == 429 and again.headers["retry-after"] == "5"
        second = asyncio.create_task(client.get(url, headers=w.mother))  # the school's 2nd place
        await _places_taken(a.id, 2)
        third, _, _ = await _parent(owner_engine, a, w.child, [w.child])
        assert (await client.get(url, headers=third)).status_code == 503  # the school is full
        # the office prints as if nothing happened
        office = await client.get(f"{F}/challans/{challan}/pdf", headers=w.f.h)
        assert office.status_code == 200
        # another school's parent still has a place (waits for the one parent render thread)
        abroad = asyncio.create_task(
            client.get(f"{P}/{other.child}/challans/{theirs}/pdf", headers=other.father)
        )
        await _places_taken(b.id, 1)
    finally:
        busy.set()
    for task in (first, second, abroad):
        assert (await task).status_code == 200
    assert pdf_render.PARENT.schools[a.id] == pdf_render.PARENT.schools[b.id] == 0
    assert (await client.get(url, headers=w.father)).status_code == 200  # the turn was given back
