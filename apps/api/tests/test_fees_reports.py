"""M4 fee reports: collection, month summary, fee list and their CSV downloads."""

import csv
import io
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.csvfile import safe_cell as _safe
from app.modules.fees.payments import PaymentCreate, collect
from app.modules.fees.reports import _rupees
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _h, _one, _user
from tests.test_fees_api import (
    EXAM,
    TUITION,
    F,
    Fees,
    enable,
    generate,
    pay,
    setup_fees,
)
from tests.test_fees_discounts import ask, body, set_limit

pytestmark = pytest.mark.anyio

R = f"{F}/reports"
KARACHI = timezone(timedelta(hours=5))  # tenants.timezone default; Pakistan has no DST


async def get(client: httpx.AsyncClient, f: Fees, path: str, **params: Any) -> Any:
    r = await client.get(f"{R}/{path}", headers=f.h, params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def get_csv(client: httpx.AsyncClient, f: Fees, path: str, **params: Any) -> list[list[str]]:
    r = await client.get(f"{R}/{path}", headers=f.h, params=params)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "text/csv; charset=utf-8"
    assert r.headers["content-disposition"].startswith("attachment; filename=")
    assert r.content.startswith(b"\xef\xbb\xbf")
    return list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"), newline="")))


async def pay_at(owner: AsyncEngine, f: Fees, student: str, amount: int, at: datetime) -> UUID:
    """A payment dated in the past: only the owner role may set received_at."""
    async with owner.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        body = PaymentCreate(
            student_id=UUID(student), amount_minor=amount, method="cash", idempotency_key=uuid4()
        )
        payment_id, _ = await collect(conn, body, f.school.user_id, received_at=at)
    return payment_id


async def make_overdue(owner: AsyncEngine, f: Fees, period: str) -> None:
    async with owner.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        await conn.execute(text("ALTER TABLE fee_challans DISABLE TRIGGER fee_challan_guard"))
        await conn.execute(
            text("UPDATE fee_challans SET issue_date = :d, due_date = :d WHERE period = :p"),
            {"d": f.today - timedelta(days=1), "p": period},
        )
        await conn.execute(text("ALTER TABLE fee_challans ENABLE TRIGGER fee_challan_guard"))


@asynccontextmanager
async def zero_challan(
    owner: AsyncEngine, f: Fees, student: str, period: str
) -> AsyncIterator[None]:
    """A challan of 0 (a full discount). Works before and after the discounts migration: the
    checks that forbid it are lifted for the insert and put back as they were."""
    async with owner.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        check = (
            await conn.execute(
                text(
                    "SELECT pg_get_constraintdef(oid) FROM pg_constraint"
                    " WHERE conname = 'fee_challans_total'"
                )
            )
        ).scalar_one_or_none()
        await conn.execute(
            text("ALTER TABLE fee_challans DROP CONSTRAINT IF EXISTS fee_challans_total")
        )
        await conn.execute(text("ALTER TABLE fee_challans DISABLE TRIGGER fee_challan_total"))
        await conn.execute(
            text(
                "INSERT INTO fee_challans (challan_no, student_id, session_id, section_id, period,"
                " issue_date, due_date, total_minor) SELECT 'CH-ZERO', :st, session_id,"
                " section_id, :p, :d, :d, 0 FROM enrollments WHERE student_id = :st"
            ),
            {"st": student, "p": period, "d": f.today - timedelta(days=1)},
        )
        await conn.execute(text("ALTER TABLE fee_challans ENABLE TRIGGER fee_challan_total"))
    try:
        yield
    finally:
        if check is not None:
            restore = f"ALTER TABLE fee_challans ADD CONSTRAINT fee_challans_total {check}"
            async with owner.begin() as conn:
                await conn.execute(text(restore.removesuffix(" NOT VALID") + " NOT VALID"))


async def sql(conn: AsyncConnection, query: str, **params: object) -> list[tuple[Any, ...]]:
    return [tuple(r) for r in await conn.execute(text(query), params)]


async def test_reports_match_the_ledger(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    last, now = f.month(1), f.period
    await generate(client, f, period=last)
    await make_overdue(owner_engine, f, last)
    await generate(client, f)
    r = await client.post(
        f"{F}/challans/generate", headers=f.h, json={**f.body(), "class_id": f.far_class}
    )
    assert r.json()["created"] == 1
    s0, s1, s2 = f.students

    yesterday = datetime.now(KARACHI) - timedelta(days=1)
    old = await pay_at(owner_engine, f, s0, TUITION + 7, yesterday)
    await pay(client, f, s1, 100_003)
    r = await client.post(f"{F}/payments/{old}/reverse", headers=f.h, json={"reason": "wrong"})
    assert r.status_code == 201, r.text
    await pay(client, f, s0, 50_001)
    r = await client.post(
        f"{F}/payments",
        headers=f.h,
        json={
            "student_id": f.far_student,
            "amount_minor": 12_345,
            "method": "bank",
            "reference": "TRX 9",
            "idempotency_key": str(uuid4()),
        },
    )
    assert r.status_code == 201, r.text
    # s2's current challan is voided: it must disappear from every report
    listed = await client.get(f"{F}/challans", headers=f.h, params={"period": now})
    void_id = next(c["id"] for c in listed.json()["items"] if c["student_id"] == s2)
    r = await client.post(f"{F}/challans/{void_id}/void", headers=f.h, json={"reason": "r"})
    assert r.status_code == 200, r.text
    # s1 moves to another section, s2 leaves
    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        section_b = await _one(
            conn,
            "INSERT INTO sections (class_id, name) VALUES (:c, 'B') RETURNING id",
            c=f.mine_class,
        )
        await conn.execute(
            text("UPDATE enrollments SET section_id = :s, roll_no = NULL WHERE student_id = :st"),
            {"s": section_b, "st": s1},
        )
        await conn.execute(
            text("UPDATE enrollments SET status = 'left' WHERE student_id = :st"), {"st": s2}
        )
        await conn.execute(
            text("UPDATE students SET status = 'inactive' WHERE id = :st"), {"st": s2}
        )

    async with zero_challan(owner_engine, f, s2, f.month(2)):
        async with owner_engine.begin() as conn:
            await set_context(conn, f.school.id, TEST_USER_ID)
            billed = dict(
                await sql(
                    conn,
                    "SELECT period, sum(total_minor) FROM fee_challans WHERE voided_at IS NULL"
                    " GROUP BY period",
                )
            )
            paid = dict(
                await sql(
                    conn,
                    "SELECT ch.period, sum(a.amount_minor) FROM payment_allocations a"
                    " JOIN fee_challans ch ON ch.id = a.challan_id"
                    " WHERE ch.voided_at IS NULL GROUP BY ch.period",
                )
            )
            [(received, reversed_, cash, bank, today_net)] = await sql(
                conn,
                "SELECT sum(amount_minor) FILTER (WHERE amount_minor > 0),"
                " -sum(amount_minor) FILTER (WHERE amount_minor < 0),"
                " sum(amount_minor) FILTER (WHERE method = 'cash'),"
                " sum(amount_minor) FILTER (WHERE method = 'bank'),"
                " sum(amount_minor) FILTER (WHERE (received_at AT TIME ZONE 'Asia/Karachi')::date"
                " = :d) FROM payments",
                d=f.today,
            )

        # -------- collection
        rng = {"from": (f.today - timedelta(days=1)).isoformat(), "to": f.today.isoformat()}
        report = await get(client, f, "collection", **rng)
        totals = report["totals"]
        assert (totals["received_minor"], totals["reversed_minor"]) == (received, reversed_)
        assert (totals["cash_minor"], totals["bank_minor"]) == (cash, bank)
        assert totals["net_minor"] == received - reversed_ == cash + bank
        assert (totals["payment_count"], totals["reversal_count"]) == (4, 1)
        assert report["total_lines"] == 5 == len(report["lines"])
        # the reversal counts on the day it was entered, not on the payment's day
        first, second = report["by_day"]
        assert first["date"] == (f.today - timedelta(days=1)).isoformat()
        assert (first["net_minor"], first["reversed_minor"]) == (TUITION + 7, 0)
        assert (second["net_minor"], second["reversed_minor"]) == (today_net, TUITION + 7)
        for breakdown in ("by_day", "by_method", "by_cashier"):
            assert sum(x["net_minor"] for x in report[breakdown]) == totals["net_minor"]
        reversal = next(x for x in report["lines"] if x["amount_minor"] < 0)
        assert reversal["reason"] == "wrong" and reversal["reverses_payment_id"] == str(old)
        paged = await get(client, f, "collection", page=2, page_size=2, **rng)
        assert paged["lines"] == report["lines"][2:4] and paged["totals"] == totals
        till = (await client.get(f"{F}/collections/today", headers=f.h)).json()
        day = await get(client, f, "collection", **{"from": str(f.today), "to": str(f.today)})
        assert (
            day["totals"]["net_minor"],
            day["totals"]["cash_minor"],
            day["totals"]["bank_minor"],
            day["totals"]["payment_count"],
            day["totals"]["reversal_count"],
        ) == (
            till["total_minor"],
            till["cash_minor"],
            till["bank_minor"],
            till["payment_count"],
            till["reversal_count"],
        )

        # -------- month summary
        months = {p: await get(client, f, "month", period=p) for p in billed}
        for period, summary in months.items():
            total = summary["total"]
            assert total["billed_minor"] == billed[period]
            assert total["collected_minor"] == paid.get(period, 0)
            assert total["outstanding_minor"] == billed[period] - paid.get(period, 0)
            for key in total:
                assert total[key] == sum(s[key] for s in summary["sections"]), key
        # still on section A, where the challans were issued; the void one is gone
        assert [
            (s["class_name"], s["section_name"], s["students"]) for s in months[now]["sections"]
        ]
        assert [(s["section_name"], s["students"]) for s in months[now]["sections"]] == [
            ("A", 2),
            ("A", 1),
        ]
        assert months[f.month(2)]["total"] == {
            "students": 1,
            "billed_minor": 0,
            "collected_minor": 0,
            "outstanding_minor": 0,
            "overdue_minor": 0,
        }
        late = (await client.get(f"{F}/defaulters", headers=f.h)).json()
        assert late["total_overdue_minor"] > 0
        assert late["total_overdue_minor"] == sum(
            m["total"]["overdue_minor"] for m in months.values()
        )

        # -------- fee list
        fees = await get(client, f, "fee-list", class_id=f.mine_class)
        assert len(fees["months"]) == len(fees["month_totals"]) >= 8
        rows = {r["student_id"]: r for r in fees["rows"]}
        assert set(rows) == {s0, s1, s2} and len(fees["rows"]) == 3
        assert rows[s1]["section_name"] == "A"  # of the challans, not the new enrolment
        assert rows[s2]["student_status"] == "inactive"  # left, but was billed
        cells = dict(zip(fees["months"], rows[s2]["cells"], strict=True))
        assert cells[now] is None  # void
        assert (cells[f.month(2)]["billed_minor"], cells[f.month(2)]["status"]) == (0, "paid")
        assert not cells[f.month(2)]["overdue"]
        assert cells[last]["overdue"] and cells[last]["status"] == "unpaid"
        far = await get(client, f, "fee-list", class_id=f.far_class)
        for i, period in enumerate(fees["months"]):
            summaries = months.get(period)
            want = summaries["total"] if summaries else {}
            for key, other in (
                ("billed_minor", "billed_minor"),
                ("paid_minor", "collected_minor"),
                ("balance_minor", "outstanding_minor"),
            ):
                both = fees["month_totals"][i][key] + far["month_totals"][i][key]
                assert both == want.get(other, 0), (period, key)
        for key in fees["total"]:
            assert fees["total"][key] == sum(r["total"][key] for r in fees["rows"])
            assert fees["total"][key] == sum(m[key] for m in fees["month_totals"])

        # -------- the downloads say the same
        lines = await get_csv(client, f, "collection.csv", **rng)
        assert len(lines) == 1 + 5 + 1
        net = f"{totals['net_minor'] / 100:.2f}"
        assert lines[-1][0] == "Total" and lines[-1][9] == net
        assert f"-{(TUITION + 7) / 100:.2f}" in [x[9] for x in lines]  # our own minus stays
        lines = await get_csv(client, f, "month.csv", period=now)
        assert lines[-1][4] == f"{billed[now] / 100:.2f}" and len(lines) == 4
        lines = await get_csv(client, f, "fee-list.csv", class_id=f.mine_class)
        assert len(lines) == 1 + 3 + 1 and len({len(x) for x in lines}) == 1
        assert lines[-1][-3] == f"{fees['total']['billed_minor'] / 100:.2f}"


async def test_date_edges_around_local_midnight(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f, period=f.month(1))
    day = f.today - timedelta(days=3)
    midnight = datetime(day.year, day.month, day.day, tzinfo=KARACHI)  # 19:00 UTC the day before
    tick = timedelta(microseconds=1)
    for amount, at in (
        (1, midnight - tick),
        (2, midnight),
        (4, midnight + timedelta(days=1) - tick),
        (8, midnight + timedelta(days=1)),
    ):
        await pay_at(owner_engine, f, f.students[0], amount, at)

    async def net(start: date, end: date) -> int:
        report = await get(client, f, "collection", **{"from": start, "to": end})
        assert [x["date"] for x in report["by_day"]] == sorted({x["date"] for x in report["lines"]})
        return int(report["totals"]["net_minor"])

    one = timedelta(days=1)
    assert await net(day, day) == 6
    assert await net(day - one, day - one) == 1
    assert await net(day + one, day + one) == 8
    assert await net(day - one, day + one) == 15
    assert await net(day - timedelta(days=365), day) == 7  # 366 days is the most
    for start, end in ((day, day - one), (day - timedelta(days=366), day)):
        for path in ("collection", "collection.csv"):
            r = await client.get(
                f"{R}/{path}", headers=f.h, params={"from": str(start), "to": str(end)}
            )
            assert r.status_code == 422, r.text
    for params in ({"from": "2026-13-01", "to": str(day)}, {"to": str(day)}):
        r = await client.get(f"{R}/collection", headers=f.h, params=params)
        assert r.status_code == 422
    # also digits that are not 0-9: they used to reach the file name header
    for period in ("2026-13", "2\u0662\u0662\u0666-01", "\uff12\uff10\uff12\uff16-01"):
        for path in ("month", "month.csv"):
            r = await client.get(f"{R}/{path}", headers=f.h, params={"period": period})
            assert r.status_code == 422, r.text


async def test_csv_neutralises_formulas_and_keeps_urdu(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    names = ['=HYPERLINK("http://x","y")', "@cmd", 'محمد علی, "عرف"']
    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        for student, name, number in zip(f.students, names, ("+1", "-2", "\t3"), strict=True):
            await conn.execute(
                text("UPDATE students SET first_name = :n, admission_no = :no WHERE id = :s"),
                {"n": name, "no": number, "s": student},
            )
    await generate(client, f)
    r = await client.post(
        f"{F}/payments",
        headers=f.h,
        json={
            "student_id": f.students[2],
            "amount_minor": 5,
            "method": "bank",
            "reference": "=1+1",
            "idempotency_key": str(uuid4()),
        },
    )
    assert r.status_code == 201, r.text
    r = await client.post(
        f"{F}/payments/{r.json()['id']}/reverse", headers=f.h, json={"reason": "-oops"}
    )
    assert r.status_code == 201, r.text

    lines = await get_csv(client, f, "collection.csv", **{"from": f.today, "to": f.today})
    assert [x[4] for x in lines[1:3]] == ["'\t3"] * 2
    assert [x[5] for x in lines[1:3]] == [names[2]] * 2
    assert [x[7] for x in lines[1:3]] == ["'=1+1"] * 2
    assert lines[2][11] == "'-oops"
    assert (lines[1][9], lines[2][9]) == ("0.05", "-0.05")
    r = await client.get(
        f"{R}/collection.csv", headers=f.h, params={"from": str(f.today), "to": str(f.today)}
    )
    raw = r.content.decode("utf-8-sig")
    assert '"\'=1+1"' in raw and ",-0.05," in raw  # text is quoted, our numbers are numbers
    rows = await get_csv(client, f, "fee-list.csv", class_id=f.mine_class)
    assert sorted((x[0], x[1]) for x in rows[1:-1]) == sorted(
        [("'+1", "'" + names[0]), ("'-2", "'@cmd"), ("'\t3", names[2])]
    )
    assert f"{TUITION / 100:.2f}" in rows[1]


async def test_scope_permissions_other_school_and_module(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    f = await setup_fees(client, owner_engine, a)
    await generate(client, f)
    r = await client.post(
        f"{F}/challans/generate", headers=f.h, json={**f.body(), "class_id": f.far_class}
    )
    assert r.status_code == 200, r.text
    await pay(client, f, f.students[0], 100)
    await pay(client, f, f.far_student, 200)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        clerk = _h(a, await _user(conn, "accountant", a.branch_ids[0]))
        teacher = _h(a, await _user(conn, "teacher"))
        session_id = str(await _one(conn, "SELECT id FROM academic_sessions WHERE is_current"))

    today = {"from": f.today.isoformat(), "to": f.today.isoformat()}
    queries: list[tuple[str, dict[str, Any]]] = [
        ("collection", today),
        ("month", {"period": f.period}),
        ("fee-list", {"class_id": f.mine_class}),
    ]
    every = [(path + ext, params) for path, params in queries for ext in ("", ".csv")]

    async def codes(headers: dict[str, str], **override: Any) -> list[int]:
        return [
            (
                await client.get(f"{R}/{path}", headers=headers, params={**params, **override})
            ).status_code
            for path, params in every
        ]

    assert await codes(clerk) == [200] * 6
    for path, params in every:
        r = await client.get(f"{R}/{path}", headers=f.h, params=params)
        assert r.headers["cache-control"] == "no-store", path
    assert await codes(teacher) == [403] * 6
    # the other branch is left out, and its class is 404
    mine = (await client.get(f"{R}/collection", headers=clerk, params=today)).json()
    assert mine["totals"]["net_minor"] == 100 and mine["total_lines"] == 1
    month = (await client.get(f"{R}/month", headers=clerk, params={"period": f.period})).json()
    assert month["total"]["students"] == 3
    assert f.far_class not in str(month)
    for path in ("fee-list", "fee-list.csv"):
        r = await client.get(f"{R}/{path}", headers=clerk, params={"class_id": f.far_class})
        assert r.status_code == 404
    for path, params in every:
        if path in ("collection.csv", "fee-list.csv"):
            body = (await client.get(f"{R}/{path}", headers=clerk, params=params)).text
            assert "G2-1" not in body and "G1-1" in body, path

    # school B sees nothing of school A
    await enable(owner_engine, b)
    g = await setup_fees(client, owner_engine, b)
    empty = await get(client, g, "collection", **today)
    assert empty["totals"]["net_minor"] == 0 and empty["lines"] == []
    assert (await get(client, g, "month", period=g.period))["sections"] == []
    for params in (
        {"class_id": f.mine_class},
        {"class_id": g.mine_class, "session_id": session_id},
        {"class_id": str(uuid4())},
    ):
        for path in ("fee-list", "fee-list.csv"):
            r = await client.get(f"{R}/{path}", headers=g.h, params=params)
            assert r.status_code == 404, r.text

    await enable(owner_engine, a, False)
    assert await codes(f.h) == [403] * 6


def test_csv_cells_that_could_run_as_a_formula() -> None:
    hidden = ("", " ", "\u00a0", "\u200b", "\ufeff", "\u202e", " \t")
    for lead in hidden:
        for start in "=+-@\uff1d\uff0b\uff0d\uff20":
            assert _safe(f"{lead}{start}1+1") == f"'{lead}{start}1+1", repr(lead + start)
    assert _safe("\tAli") == "'\tAli"
    for plain in ("Ali", " Ali", "\u200fمحمد", "x;=1+1", "", "   "):
        assert _safe(plain) == plain
    assert _safe(_rupees(-5)) == Decimal("-0.05") and str(_safe(_rupees(0))) == "0.00"


async def test_session_longer_than_24_months(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    url = "/api/v1/academic-sessions"
    for n, (start, end, code) in enumerate(
        (
            ("2030-04-01", "2032-03-31", 201),
            ("2030-04-15", "2032-04-14", 201),
            ("2030-04-01", "2032-04-01", 422),
            ("0001-01-01", "9999-12-31", 422),
        )
    ):
        body = {"name": f"S{n}", "starts_on": start, "ends_on": end}
        r = await client.post(url, headers=f.h, json=body)
        assert r.status_code == code, r.text
        if n == 0:
            made = r.json()["id"]
    # one changed date is checked against the other, stored one
    for change in ({"ends_on": "2040-01-01"}, {"starts_on": "2020-01-01"}):
        r = await client.patch(f"{url}/{made}", headers=f.h, json=change)
        assert r.status_code == 422, r.text
    # a row from before the limit
    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE academic_sessions SET ends_on = '9999-12-31' WHERE is_current")
        )
    for path in ("fee-list", "fee-list.csv"):
        r = await client.get(f"{R}/{path}", headers=f.h, params={"class_id": f.mine_class})
        assert r.status_code == 422, r.text


async def test_discounted_and_zero_challans_in_all_reports(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    s0, s1, s2 = f.students
    await set_limit(client, owner_engine, f, 100)
    await ask(client, f.h, body(f, s0, value=10))
    await ask(client, f.h, body(f, s1, "waiver", None))  # tuition is the only monthly head
    await generate(client, f)
    cut = TUITION - TUITION // 10
    await pay(client, f, s0, cut)
    billed, paid = cut + TUITION, cut

    month = await get(client, f, "month", period=f.period)
    assert month["total"] == {
        "students": 3,
        "billed_minor": billed,
        "collected_minor": paid,
        "outstanding_minor": billed - paid,
        "overdue_minor": 0,
    }
    fees = await get(client, f, "fee-list", class_id=f.mine_class)
    i = fees["months"].index(f.period)
    cells = {r["student_id"]: r["cells"][i] for r in fees["rows"]}
    assert [
        (cells[s]["billed_minor"], cells[s]["balance_minor"], cells[s]["status"])
        for s in (s0, s1, s2)
    ] == [(cut, 0, "paid"), (0, 0, "paid"), (TUITION, TUITION, "unpaid")]
    assert fees["month_totals"][i] == {
        "billed_minor": billed,
        "paid_minor": paid,
        "balance_minor": billed - paid,
    }
    day = {"from": str(f.today), "to": str(f.today)}
    report = await get(client, f, "collection", **day)
    assert report["totals"]["net_minor"] == paid and report["total_lines"] == 1
    assert [x["student_id"] for x in report["lines"]] == [s0]  # nothing to collect for s1

    lines = await get_csv(client, f, "month.csv", period=f.period)
    assert lines[-1][3:6] == ["3", f"{billed / 100:.2f}", f"{paid / 100:.2f}"]
    lines = await get_csv(client, f, "fee-list.csv", class_id=f.mine_class)
    at = 4 + 4 * i  # billed, paid, balance, status of this month
    assert ["0.00", "0.00", "0.00", "paid"] in [x[at : at + 4] for x in lines[1:-1]]
    assert lines[-1][at] == f"{billed / 100:.2f}"
    lines = await get_csv(client, f, "collection.csv", **day)
    assert lines[-1][9] == f"{paid / 100:.2f}" and len(lines) == 3


BULK = 1500  # students, each with 12 months of challans and 11 months paid
# Row-by-row ledger checks and audit logging take minutes on a bulk load or clean-up. The rows
# below add up, `audit_stamp` stays on, and a rolled-back block leaves the triggers as they were.
FEE_TABLES = ("payment_allocations", "payments", "fee_challan_items", "fee_challans")
BULK_OFF = (
    ("students", "audit_log"),
    ("enrollments", "audit_log"),
    *((table, "audit_log") for table in FEE_TABLES),
    ("fee_challans", "fee_challan_guard"),
    ("fee_challans", "fee_challan_total"),
    ("fee_challan_items", "fee_challan_total"),
    ("payments", "payment_guard"),
    ("payments", "payment_sum"),
    ("payment_allocations", "payment_allocation_guard"),
    ("payment_allocations", "payment_sum"),
)


@asynccontextmanager
async def bulk_writes(owner: AsyncEngine, school: School) -> AsyncIterator[AsyncConnection]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        for table, trigger in BULK_OFF:
            await conn.execute(text(f"ALTER TABLE {table} DISABLE TRIGGER {trigger}"))
        yield conn
        for table, trigger in BULK_OFF:
            await conn.execute(text(f"ALTER TABLE {table} ENABLE TRIGGER {trigger}"))


async def big_school(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, school: School
) -> tuple[Fees, list[str], list[str]]:
    """1,500 students in five classes of 300 with a year of challans, 11 months of them paid."""
    f = await setup_fees(client, owner_engine, school)
    start = f.today.replace(day=1) - timedelta(days=330)
    periods = []
    y, m = start.year, start.month
    for _ in range(12):
        periods.append(f"{y}-{m:02d}")
        y, m = (y, m + 1) if m < 12 else (y + 1, 1)
    async with bulk_writes(owner_engine, school) as conn:
        await conn.execute(
            text("UPDATE academic_sessions SET starts_on = :s WHERE is_current"), {"s": start}
        )
        classes = [f.mine_class]
        sections = [f.mine.section]
        for n in range(4):
            class_id = await _one(
                conn,
                "INSERT INTO classes (branch_id, name) VALUES (:b, :n) RETURNING id",
                b=f.school.branch_ids[0],
                n=f"Big {n}",
            )
            classes.append(str(class_id))
            sections.append(
                str(
                    await _one(
                        conn,
                        "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id",
                        c=class_id,
                    )
                )
            )
        await conn.execute(
            text(
                "WITH st AS (INSERT INTO students (branch_id, admission_no, family_id,"
                " first_name) SELECT :b, 'B-' || n, (SELECT id FROM families LIMIT 1),"
                " 'Student ' || n FROM generate_series(1, :count) n RETURNING id, admission_no)"
                " INSERT INTO enrollments (student_id, session_id, section_id)"
                " SELECT st.id, s.id, (CAST(:secs AS uuid[]))[1 + substr(st.admission_no, 3)::int"
                " % 5] FROM st, academic_sessions s WHERE s.is_current"
            ),
            {"b": f.school.branch_ids[0], "count": BULK, "secs": sections},
        )
        await conn.execute(
            text(
                "INSERT INTO fee_challans (challan_no, student_id, session_id, section_id, period,"
                " issue_date, due_date, total_minor) SELECT 'B' || p || '-' || e.student_id,"
                " e.student_id, e.session_id, e.section_id, p, :d, :d, :total FROM enrollments e"
                " JOIN students st ON st.id = e.student_id AND st.admission_no LIKE 'B-%'"
                " CROSS JOIN unnest(CAST(:periods AS text[])) p"
            ),
            {"d": f.today - timedelta(days=1), "total": TUITION + EXAM, "periods": periods},
        )
        await conn.execute(
            text(
                "INSERT INTO fee_challan_items (challan_id, fee_head_id, description,"
                " amount_minor) SELECT ch.id, h.head, h.head::text, h.amount FROM fee_challans ch,"
                " (VALUES (CAST(:t AS uuid), CAST(:ta AS bigint)), (CAST(:e AS uuid),"
                " CAST(:ea AS bigint))) AS h(head, amount)"
            ),
            {"t": f.tuition, "ta": TUITION, "e": f.exam, "ea": EXAM},
        )
        await conn.execute(
            text(
                "INSERT INTO payments (receipt_no, student_id, method, amount_minor, received_by,"
                " received_at, idempotency_key) SELECT 'B-' || challan_no, student_id, 'cash',"
                " total_minor, :by,"
                " now() - make_interval(days => (row_number() OVER () % 360)::int),"
                " gen_random_uuid() FROM fee_challans WHERE period <> :last"
            ),
            {"by": f.school.user_id, "last": periods[-1]},
        )
        await conn.execute(text("ANALYZE payments"))  # else the join below is a nested loop
        await conn.execute(text("ANALYZE fee_challans"))
        await conn.execute(
            text(
                "INSERT INTO payment_allocations (payment_id, challan_id, amount_minor)"
                " SELECT p.id, ch.id, ch.total_minor FROM payments p JOIN fee_challans ch"
                " ON ch.student_id = p.student_id AND p.receipt_no = 'B-' || ch.challan_no"
            )
        )

    async with owner_engine.begin() as conn:  # what autovacuum does on a live server
        for table in ("students", "enrollments", "fee_challans", "payments", "payment_allocations"):
            await conn.execute(text(f"ANALYZE {table}"))
    return f, classes, periods


async def test_reports_stay_fast_for_a_big_school(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """Each report and download answers in about 1 s or less on an idle machine (printed with
    -s). A busy runner is several times slower, so the limit is 5 s: it still catches a query or
    a loop per row."""
    f, classes, periods = await big_school(client, owner_engine, two_schools[0])

    async def timed(path: str, **params: Any) -> None:
        best = 60.0
        for _ in range(3):
            began = time.perf_counter()
            r = await client.get(f"{R}/{path}", headers=f.h, params=params)
            best = min(best, time.perf_counter() - began)
            assert r.status_code == 200, r.text
        print(f"{path}: {best:.3f}s {len(r.content)} bytes")
        assert best < 5.0, f"{path} took {best:.3f}s"

    year = {"from": f.today - timedelta(days=365), "to": f.today}
    for ext in ("", ".csv"):
        await timed(f"collection{ext}", **year)
        await timed(f"month{ext}", period=periods[-1])
        await timed(f"fee-list{ext}", class_id=classes[1])
    month = await get(client, f, "month", period=periods[-1])
    assert month["total"]["students"] == BULK
    assert month["total"]["overdue_minor"] == BULK * (TUITION + EXAM)
    assert len((await get(client, f, "fee-list", class_id=classes[1]))["rows"]) == BULK // 5

    async with bulk_writes(owner_engine, f.school) as conn:  # the fixture's clean-up is slow
        for table in FEE_TABLES:
            await conn.execute(text(f"DELETE FROM {table}"))  # noqa: S608 (fixed names)
        await conn.execute(text("DELETE FROM enrollments"))
        await conn.execute(text("DELETE FROM students WHERE admission_no LIKE 'B-%'"))
