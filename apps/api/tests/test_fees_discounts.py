"""M4 discounts with approval and previous-balance lines: API and the database rules."""

import asyncio
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.fees import challans
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _h, _user
from tests.test_fees_api import (
    EXAM,
    TUITION,
    F,
    Fees,
    assert_ledger_adds_up,
    enable,
    generate,
    pay,
    pay_body,
    setup_fees,
)

pytestmark = pytest.mark.anyio

NEW_TABLES = ("fee_settings", "student_fee_adjustments", "fee_challan_previous")


async def staff(owner: AsyncEngine, f: Fees, role: str, branch: int | None = None) -> UUID:
    async with owner.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        return await _user(conn, role, None if branch is None else f.school.branch_ids[branch])


def body(f: Fees, student: str, kind: str = "percent", value: int | None = 10, **kw: object) -> Any:
    return {
        "student_id": student,
        "fee_head_id": f.tuition,
        "type": kind,
        "value": value,
        "first_period": f.month(1),
        "last_period": f.month(-1),
        "reason": "sibling",
        **kw,
    }


async def ask(
    client: httpx.AsyncClient, h: dict[str, str], payload: dict[str, object]
) -> dict[str, Any]:
    r = await client.post(f"{F}/discounts", headers=h, json=payload)
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


async def act(
    client: httpx.AsyncClient, h: dict[str, str], discount: str, what: str
) -> httpx.Response:
    return await client.post(f"{F}/discounts/{discount}/{what}", headers=h, json={"reason": "ok"})


async def set_limit(client: httpx.AsyncClient, owner: AsyncEngine, f: Fees, pct: int) -> None:
    """By a new principal each time, so nobody else's requests are held back (S1)."""
    boss = _h(f.school, await staff(owner, f, "principal"))
    r = await client.put(f"{F}/discount-settings", headers=boss, json={"limit_pct": pct})
    assert r.status_code == 200, r.text


async def challan_of(
    client: httpx.AsyncClient, f: Fees, student: str, period: str
) -> dict[str, Any]:
    listed = await client.get(f"{F}/challans", headers=f.h, params={"period": period})
    [row] = [
        c for c in listed.json()["items"] if c["student_id"] == student and c["status"] != "void"
    ]
    r = await client.get(f"{F}/challans/{row['id']}", headers=f.h)
    assert r.status_code == 200, r.text
    return r.json()  # type: ignore[no-any-return]


async def test_maker_checker_and_limit(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    accountant = _h(f.school, await staff(owner_engine, f, "accountant"))
    principal = _h(f.school, await staff(owner_engine, f, "principal"))
    s0, s1, s2 = f.students

    got = (await client.get(f"{F}/discount-settings", headers=accountant)).json()
    assert got == {"limit_pct": 0, "can_edit": False, "own_auto_approval": False}
    # limit 0: everything waits
    mine = await ask(client, f.h, body(f, s0, value=1))
    assert (mine["status"], mine["can_decide"], mine["can_end"]) == ("pending", False, True)
    assert (await act(client, f.h, mine["id"], "approve")).status_code == 403  # own request
    assert (await act(client, f.h, mine["id"], "reject")).status_code == 403
    theirs = await ask(client, accountant, body(f, s1, value=50))
    assert (await act(client, accountant, theirs["id"], "approve")).status_code == 403
    r = await client.put(f"{F}/discount-settings", headers=accountant, json={"limit_pct": 100})
    assert r.status_code == 403
    listed = (await client.get(f"{F}/discounts", headers=principal)).json()
    assert (listed["total"], listed["pending_count"]) == (2, 2)

    ok = await act(client, principal, theirs["id"], "approve")
    assert ok.status_code == 200, ok.text
    assert (ok.json()["status"], ok.json()["decision_reason"]) == ("approved", "ok")
    assert (await act(client, principal, theirs["id"], "approve")).status_code == 409
    assert (await act(client, principal, theirs["id"], "reject")).status_code == 409
    no = await act(client, principal, mine["id"], "reject")
    assert no.json()["status"] == "rejected"
    assert (await act(client, f.h, mine["id"], "end")).status_code == 409

    # edges of a 20% limit: 20% of 250000 = 50000
    await set_limit(client, owner_engine, f, 20)
    for i, (kind, value, status) in enumerate(
        (
            ("percent", 20, "approved"),
            ("percent", 21, "pending"),
            ("fixed", TUITION // 5, "approved"),
            ("fixed", TUITION // 5 + 1, "pending"),
            ("waiver", None, "pending"),
        )
    ):
        month = f.month(-2 - i)  # separate months: no overlap
        d = await ask(
            client, accountant, body(f, s2, kind, value, first_period=month, last_period=month)
        )
        assert d["status"] == status, (kind, value)
        assert d["decided_by_name"] is None
    await set_limit(client, owner_engine, f, 100)
    waived = await ask(
        client,
        accountant,
        body(f, s2, "waiver", None, first_period="2001-01", last_period="2001-02"),
    )
    assert waived["status"] == "approved"

    for bad in (
        body(f, s0, value=101),
        body(f, s0, value=0),
        body(f, s0, value=10.5),  # type: ignore[arg-type]
        body(f, s0, "waiver", 5),
        body(f, s0, "fixed", None),
        body(f, s0, first_period=f.month(-1), last_period=f.month(1)),
        body(f, s0, reason="  "),
        body(f, s0, reason="a\x00b"),
    ):
        r = await client.post(f"{F}/discounts", headers=f.h, json=bad)
        assert r.status_code == 422, (bad, r.text)


async def test_overlaps_are_refused_also_in_parallel(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    runs = await asyncio.gather(
        *(client.post(f"{F}/discounts", headers=f.h, json=body(f, f.students[0])) for _ in range(6))
    )
    assert sorted(r.status_code for r in runs) == [201] + [409] * 5, [r.text for r in runs]
    first = next(r.json() for r in runs if r.status_code == 201)
    touching = body(f, f.students[0], first_period=f.month(-1), last_period=f.month(-3))
    assert (await client.post(f"{F}/discounts", headers=f.h, json=touching)).status_code == 409
    # the next month, another head and another student are free
    await ask(
        client, f.h, body(f, f.students[0], first_period=f.month(-2), last_period=f.month(-3))
    )
    await ask(client, f.h, body(f, f.students[0], fee_head_id=f.exam))
    await ask(client, f.h, body(f, f.students[1]))
    # ended frees the months
    assert (await act(client, f.h, first["id"], "end")).json()["status"] == "ended"
    await ask(client, f.h, body(f, f.students[0]))


async def test_challans_carry_discounts_and_zero_totals(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    s0, s1, s2 = f.students
    await set_limit(client, owner_engine, f, 100)
    before = await ask(client, f.h, body(f, s0, value=33))  # tuition
    await ask(client, f.h, body(f, s0, value=33, fee_head_id=f.exam))
    await ask(client, f.h, body(f, s1, "waiver", None))
    waiver_exam = await ask(client, f.h, body(f, s1, "waiver", None, fee_head_id=f.exam))
    await ask(client, f.h, body(f, s2, "fixed", TUITION + 0, last_period=f.month(1)))

    preview = await client.post(
        f"{F}/challans/preview", headers=f.h, json=f.body(extra_head_ids=[f.exam])
    )
    p = preview.json()
    # percent rounds down to a whole paisa: 33% of 100050 = 33016.5
    expected = (TUITION - TUITION * 33 // 100) + (EXAM - 33_016)
    totals = {s["student_id"]: s["total_minor"] for s in p["students"]}
    assert totals == {s0: expected, s1: 0, s2: TUITION + EXAM}  # s2: not this month
    assert p["total_minor"] == sum(totals.values())
    assert p["challan_total_minor"] == TUITION + EXAM

    made = await generate(client, f, extra_head_ids=[f.exam])
    assert (made["created"], made["total_minor"]) == (3, p["total_minor"])
    one = await challan_of(client, f, s0, f.period)
    assert one["total_minor"] == expected
    lines = [(i["amount_minor"], i["adjustment_id"] is not None) for i in one["items"]]
    assert lines == [(EXAM, False), (-33_016, True), (TUITION, False), (-82_500, True)]

    zero = await challan_of(client, f, s1, f.period)
    assert (zero["total_minor"], zero["balance_minor"], zero["status"], zero["overdue"]) == (
        0,
        0,
        "paid",
        False,
    )
    r = await client.post(f"{F}/payments", headers=f.h, json=pay_body(s1, 1))
    assert r.status_code == 409
    history = (await client.get(f"{F}/students/{s1}", headers=f.h)).json()
    assert history["balance_minor"] == 0
    assert (await client.get(f"{F}/defaulters", headers=f.h)).json()["count"] == 0

    # later changes leave the issued challan alone; void and generate again applies them
    assert (await act(client, f.h, before["id"], "end")).status_code == 200
    assert (await act(client, f.h, waiver_exam["id"], "end")).status_code == 200
    assert (await challan_of(client, f, s0, f.period))["total_minor"] == expected
    for challan in (one, zero):
        r = await client.post(
            f"{F}/challans/{challan['id']}/void", headers=f.h, json={"reason": "discount"}
        )
        assert r.status_code == 200, r.text
    again = await generate(client, f, extra_head_ids=[f.exam])
    assert again["created"] == 2
    assert (await challan_of(client, f, s0, f.period))["total_minor"] == TUITION + EXAM - 33_016
    assert (await challan_of(client, f, s1, f.period))["total_minor"] == EXAM
    await assert_ledger_adds_up(owner_engine, f.school)


async def test_fixed_discount_pushed_above_the_limit_is_held(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    principal = _h(f.school, await staff(owner_engine, f, "principal"))
    s0, s1, _ = f.students
    await set_limit(client, owner_engine, f, 20)
    auto = await ask(client, f.h, body(f, s0, "fixed", 50_000))
    assert auto["status"] == "approved"
    asked = await ask(client, f.h, body(f, s1, "fixed", 90_000))
    assert (await act(client, principal, asked["id"], "approve")).status_code == 200

    lower = {"items": [{"fee_head_id": f.tuition, "amount_minor": 80_000}]}
    r = await client.put(f"{F}/structures/{f.mine_class}", headers=f.h, json=lower)
    assert r.status_code == 200, r.text
    shown = (await client.get(f"{F}/discounts", headers=f.h, params={"student_id": s0})).json()
    assert shown["items"][0]["held"] is True
    p = (await client.post(f"{F}/challans/preview", headers=f.h, json=f.body())).json()
    rows = {s["student_id"]: s for s in p["students"]}
    assert (rows[s0]["state"], rows[s0]["held_heads"], rows[s0]["total_minor"]) == (
        "held",
        ["Tuition"],
        0,
    )
    # approved by a person above the limit: applied, never below zero
    assert (rows[s1]["state"], rows[s1]["total_minor"]) == ("new", 0)
    assert (p["new_count"], p["held_count"], p["existing_count"]) == (2, 1, 0)

    made = await generate(client, f)
    assert (made["created"], made["held_count"], made["skipped_existing"]) == (2, 1, 0)

    assert (await act(client, f.h, auto["id"], "end")).status_code == 200
    fresh = await ask(client, f.h, body(f, s0, "fixed", 50_000))
    assert fresh["status"] == "pending"
    assert (await act(client, principal, fresh["id"], "approve")).status_code == 200
    assert (await generate(client, f))["created"] == 1
    assert (await challan_of(client, f, s0, f.period))["total_minor"] == 30_000


async def test_previous_balance_lines(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    s0, s1, _ = f.students
    for back in (2, 1):
        await generate(client, f, period=f.month(back))
    await pay(client, f, s0, TUITION + 40_000)  # older paid, newer in part
    await pay(client, f, s1, 2 * TUITION)
    await generate(client, f)

    now = await challan_of(client, f, s0, f.period)
    assert [(v["period"], v["balance_minor"]) for v in now["previous_balances"]] == [
        (f.month(1), TUITION - 40_000)
    ]
    assert (now["total_minor"], now["total_payable_minor"]) == (TUITION, 2 * TUITION - 40_000)
    paid_up = await challan_of(client, f, s1, f.period)
    assert (paid_up["previous_balances"], paid_up["total_payable_minor"]) == ([], TUITION)

    # a snapshot: paying changes the balances, not the printed lines; nothing counts twice
    await pay(client, f, s0, TUITION - 40_000)
    after = await challan_of(client, f, s0, f.period)
    assert after["previous_balances"] == now["previous_balances"]
    assert after["previous_balance_minor"] == 0
    history = (await client.get(f"{F}/students/{s0}", headers=f.h)).json()
    assert history["balance_minor"] == TUITION
    await assert_ledger_adds_up(owner_engine, f.school)


async def test_scope_other_school_module_and_audit(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    other = await setup_fees(client, owner_engine, two_schools[1])
    far_desk = _h(f.school, await staff(owner_engine, f, "accountant", 1))
    far_boss = _h(f.school, await staff(owner_engine, f, "principal", 1))
    teacher = _h(f.school, await staff(owner_engine, f, "teacher"))
    mine = await ask(client, f.h, body(f, f.students[0]))

    r = await client.post(f"{F}/discounts", headers=far_desk, json=body(f, f.students[1]))
    assert r.status_code == 404
    await ask(client, far_desk, body(f, f.far_student))
    assert (await client.get(f"{F}/discounts", headers=far_boss)).json()["total"] == 1
    for who, headers in (("far branch", far_boss), ("other school", other.h)):
        for what in ("approve", "reject", "end"):
            assert (await act(client, headers, mine["id"], what)).status_code == 404, who
    r = await client.put(f"{F}/discount-settings", headers=far_boss, json={"limit_pct": 50})
    assert r.status_code == 403  # the limit is for the whole school
    for stranger in (body(f, other.students[0]), body(f, f.students[1], fee_head_id=other.tuition)):
        assert (await client.post(f"{F}/discounts", headers=f.h, json=stranger)).status_code == 404
    assert (await client.get(f"{F}/discounts", headers=other.h)).json()["total"] == 0
    assert (await client.get(f"{F}/discounts", headers=teacher)).status_code == 403

    await set_limit(client, owner_engine, f, 5)
    assert (await act(client, far_boss, mine["id"], "end")).status_code == 404
    assert (await act(client, f.h, mine["id"], "end")).status_code == 200
    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id)
        logged = (
            await conn.execute(
                text(
                    "SELECT table_name, action, count(*) AS n FROM audit_log WHERE table_name IN"
                    " ('student_fee_adjustments', 'fee_settings') GROUP BY 1, 2"
                )
            )
        ).all()
    counts = {(r.table_name, r.action): r.n for r in logged}
    assert counts == {
        ("student_fee_adjustments", "INSERT"): 2,
        ("student_fee_adjustments", "UPDATE"): 1,
        ("fee_settings", "INSERT"): 1,
    }

    await enable(owner_engine, f.school, False)
    for r in (
        await client.get(f"{F}/discounts", headers=f.h),
        await client.get(f"{F}/discount-settings", headers=f.h),
        await client.post(f"{F}/discounts", headers=f.h, json=body(f, f.students[1])),
        await act(client, f.h, mine["id"], "approve"),
        await client.put(f"{F}/discount-settings", headers=f.h, json={"limit_pct": 1}),
    ):
        assert r.status_code == 403, r.text


async def test_database_enforces_the_rules(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    for school in two_schools:
        f = await setup_fees(client, owner_engine, school)
        await set_limit(client, owner_engine, f, 10)
        approved = await ask(client, f.h, body(f, f.students[0]))
        pending = await ask(client, f.h, body(f, f.students[1], value=50))
        await generate(client, f, period=f.month(1))
        await generate(client, f)
    for table in NEW_TABLES:
        for who in (None, *two_schools):
            async with app_engine.begin() as conn:
                await set_context(conn, who.id if who else None)
                rows = await conn.execute(text(f"SELECT DISTINCT tenant_id FROM {table}"))  # noqa: S608
                assert {r[0] for r in rows} == ({who.id} if who else set()), table

    checker = await staff(owner_engine, f, "principal")

    async def refused(match: str, sql: str, user: Any = None, **params: object) -> None:
        with pytest.raises(DBAPIError, match=match):
            async with app_engine.begin() as conn:
                await set_context(conn, f.school.id, user or f.school.user_id)
                await conn.execute(text(sql), params)

    update = "UPDATE student_fee_adjustments SET "
    approve = update + "status = 'approved', decision_reason = 'x', decided_by = :c WHERE id = :id"
    # maker = checker, even when the row is told someone else decided
    await refused("own request", approve, id=pending["id"], c=checker)
    await refused(
        "reason", update + "status = 'approved' WHERE id = :id", checker, id=pending["id"]
    )
    await refused(
        "not allowed", update + "status = 'pending' WHERE id = :id", checker, id=approved["id"]
    )
    await refused("not allowed", update + "decision_reason = 'y' WHERE id = :id", id=approved["id"])
    for sql in (
        update + "value = 100 WHERE id = :id",
        "DELETE FROM student_fee_adjustments",
        "DELETE FROM fee_settings",
        "DELETE FROM fee_challan_previous",
        "UPDATE fee_challan_previous SET balance_minor = 1",
    ):
        await refused("permission denied", sql, id=pending["id"])

    insert = (
        "INSERT INTO student_fee_adjustments (student_id, fee_head_id, type, value,"
        " first_period, last_period, reason, status, requested_by, requested_at)"
        " VALUES (:s, :h, 'percent', :v, '2001-01', '2001-01', 'x', :st, :by, now())"
    )
    row = {"s": f.students[2], "h": f.tuition, "by": checker}
    await refused("above the limit", insert, v=11, st="approved", **row)
    await refused("pending or approved", insert, v=1, st="ended", **row)
    async with app_engine.begin() as conn:  # who asked is the session's user, not the payload
        await set_context(conn, f.school.id, f.school.user_id)
        await conn.execute(text(insert), {**row, "v": 50, "st": "pending"})
        asker = await conn.execute(
            text("SELECT requested_by FROM student_fee_adjustments WHERE first_period = '2001-01'")
        )
        assert asker.scalar_one() == f.school.user_id

    challan = await challan_of(client, f, f.students[0], f.period)
    older = await challan_of(client, f, f.students[0], f.month(1))
    # nothing can be added to an issued challan
    await refused(
        "does not match",
        "INSERT INTO fee_challan_items (challan_id, fee_head_id, description, amount_minor,"
        " adjustment_id) VALUES (:c, :h, 'x', -1, :a)",
        c=challan["id"],
        h=f.tuition,
        a=approved["id"],
    )
    await refused(
        "earlier unpaid",
        "INSERT INTO fee_challan_previous (challan_id, source_challan_id, balance_minor)"
        " VALUES (:c, :s, :b)",
        c=challan["id"],
        s=older["id"],
        b=older["balance_minor"],
    )
    # a new challan in one transaction: the discount line must be the exact amount
    new_challan = (
        "INSERT INTO fee_challans (challan_no, student_id, session_id, section_id, period,"
        " issue_date, due_date, total_minor) SELECT 'X-1', student_id, session_id, section_id,"
        " '2001-02', issue_date, due_date, 1 FROM fee_challans WHERE id = :c RETURNING id"
    )
    for amount, match in ((-TUITION // 2, "does not match"), (-1, "does not match")):
        with pytest.raises(DBAPIError, match=match):
            async with app_engine.begin() as conn:
                await set_context(conn, f.school.id, f.school.user_id)
                new = (await conn.execute(text(new_challan), {"c": challan["id"]})).scalar_one()
                for value, adjustment in ((TUITION, None), (amount, approved["id"])):
                    await conn.execute(
                        text(
                            "INSERT INTO fee_challan_items (challan_id, fee_head_id, description,"
                            " amount_minor, adjustment_id) VALUES (:c, :h, 'x', :v, :a)"
                        ),
                        {"c": new, "h": f.tuition, "v": value, "a": adjustment},
                    )
    # cross-school: a composite key cannot point at another school's student
    async with owner_engine.begin() as conn:
        await set_context(conn, two_schools[0].id)
        foreign = (await conn.execute(text("SELECT id FROM students LIMIT 1"))).scalar_one()
    await refused("foreign key", insert, v=50, st="pending", **{**row, "s": foreign})


async def test_own_limit_change_gives_no_automatic_approval(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    boss_id = await staff(owner_engine, f, "principal")
    boss = _h(f.school, boss_id)
    desk = _h(f.school, await staff(owner_engine, f, "accountant"))
    s0, s1, s2 = f.students

    async def limit(pct: int) -> dict[str, Any]:
        r = await client.put(f"{F}/discount-settings", headers=boss, json={"limit_pct": pct})
        assert r.status_code == 200, r.text
        return r.json()  # type: ignore[no-any-return]

    async def settings(h: dict[str, str]) -> tuple[int, bool]:
        got = (await client.get(f"{F}/discount-settings", headers=h)).json()
        return got["limit_pct"], got["own_auto_approval"]

    # a school that never set a limit: everything waits
    assert await settings(desk) == (0, False)
    first = await ask(client, desk, body(f, s0, value=1))
    assert (first["status"], first["is_own"]) == ("pending", True)

    # the S1 path: set 100, ask, set back to 0
    assert (await limit(100))["own_auto_approval"] is False
    assert await settings(desk) == (100, True)
    own = await ask(client, boss, body(f, s1, "waiver", None))
    assert (own["status"], own["is_own"]) == ("pending", True)
    assert (await act(client, boss, own["id"], "approve")).status_code == 403
    await limit(0)
    await generate(client, f)
    assert (await challan_of(client, f, s1, f.period))["total_minor"] == TUITION

    # someone else's request within that limit is still approved at once
    await limit(100)
    theirs = await ask(client, desk, body(f, s2, "waiver", None))
    assert theirs["status"] == "approved"
    seen = (await client.get(f"{F}/discounts", headers=boss, params={"student_id": s2})).json()
    assert seen["items"][0]["is_own"] is False
    history = (await client.get(f"{F}/students/{s2}", headers=desk)).json()
    assert history["class_id"] == f.mine_class

    # neither the app nor raw SQL can get round it, and a rewrite keeps who set the value
    async def raw(sql: str, user: UUID, **params: object) -> None:
        async with app_engine.begin() as conn:
            await set_context(conn, f.school.id, user)
            await conn.execute(text(sql), params)

    other = await staff(owner_engine, f, "principal")
    await raw("UPDATE fee_settings SET discount_limit_pct = 100", other)
    with pytest.raises(DBAPIError, match="above the limit"):
        await raw(
            "INSERT INTO student_fee_adjustments (student_id, fee_head_id, type, first_period,"
            " last_period, reason, status, requested_by, requested_at) VALUES (:s, :h,"
            " 'waiver', '2001-01', '2001-01', 'x', 'approved', :by, now())",
            boss_id,
            s=s0,
            h=f.tuition,
            by=other,
        )
    again = await ask(
        client, boss, body(f, s0, "waiver", None, first_period="2001-01", last_period="2001-01")
    )
    assert again["status"] == "pending"


async def test_fee_change_during_a_run_is_409_and_writes_nothing(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await set_limit(client, owner_engine, f, 20)
    assert (await ask(client, f.h, body(f, f.students[1], "fixed", 50_000)))["status"] == "approved"
    real = challans.plan

    async def plan_then_lower_the_fee(*args: Any, **kw: Any) -> challans.Plan:
        planned = await real(*args, **kw)
        async with owner_engine.begin() as conn:
            await set_context(conn, f.school.id, TEST_USER_ID)
            await conn.execute(text("UPDATE fee_structures SET amount_minor = 80000"))
        return planned

    monkeypatch.setattr(challans, "plan", plan_then_lower_the_fee)
    r = await client.post(f"{F}/challans/generate", headers=f.h, json=f.body())
    assert (r.status_code, r.json()["detail"]) == (409, "fees changed, try again"), r.text
    assert (await client.get(f"{F}/challans", headers=f.h)).json()["total"] == 0


async def test_discount_line_needs_its_charge(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await set_limit(client, owner_engine, f, 100)
    approved = await ask(client, f.h, body(f, f.students[0], "fixed", 90_000))
    await generate(client, f, period=f.month(1))
    with pytest.raises(DBAPIError, match="does not match"):
        async with app_engine.begin() as conn:
            await set_context(conn, f.school.id, f.school.user_id)
            new = (
                await conn.execute(
                    text(
                        "INSERT INTO fee_challans (challan_no, student_id, session_id,"
                        " section_id, period, issue_date, due_date, total_minor) SELECT 'X-2',"
                        " student_id, session_id, section_id, :p, issue_date, due_date, 1"
                        " FROM fee_challans WHERE student_id = :s LIMIT 1 RETURNING id"
                    ),
                    {"p": f.period, "s": f.students[0]},
                )
            ).scalar_one()
            await conn.execute(
                text(
                    "INSERT INTO fee_challan_items (challan_id, fee_head_id, description,"
                    " amount_minor, adjustment_id) VALUES (:c, :h, 'x', -90000, :a)"
                ),
                {"c": new, "h": f.tuition, "a": approved["id"]},
            )
