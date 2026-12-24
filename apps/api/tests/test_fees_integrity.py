"""Nightly fee integrity check (M4): every kind of mismatch is planted as the owner with the
triggers off (test database only) and must be found; a clean ledger must give nothing."""

# ruff: noqa: S608  (test SQL built from fixed fragments only)

import json
import logging
from contextlib import suppress
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.db import create_engine
from app.modules.fees import integrity
from app.platform.config import get_platform_settings
from app.worker import WorkerSettings, fee_integrity_check
from scripts.fee_check import run as run_cli
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _h, _user
from tests.test_fees_api import TUITION, F, Fees, enable, generate, history, pay, setup_fees
from tests.test_platform import Admin, P, admin, platform, sign_in  # noqa: F401 (fixtures)

pytestmark = pytest.mark.anyio

LEDGER = (
    "fee_challans",
    "fee_challan_items",
    "fee_challan_previous",
    "payments",
    "payment_allocations",
)


async def ledger(client: httpx.AsyncClient, owner: AsyncEngine, school: School) -> Fees:
    """A school with a discount, a previous-balance line, a part payment and a reversal."""
    f = await setup_fees(client, owner, school)
    r = await client.post(
        f"{F}/discounts",
        headers=_h(school, await _boss(owner, school)),
        json={
            "student_id": f.students[0],
            "fee_head_id": f.tuition,
            "type": "percent",
            "value": 10,
            "first_period": f.month(2),
            "last_period": f.period,
            "reason": "sibling",
        },
    )
    assert r.status_code == 201, r.text
    if r.json()["status"] == "pending":
        ok = await client.post(
            f"{F}/discounts/{r.json()['id']}/approve", headers=f.h, json={"reason": "ok"}
        )
        assert ok.status_code == 200, ok.text
    await generate(client, f, period=f.month(1))
    await pay(client, f, f.students[0], 1000)  # part payment
    await generate(client, f)  # carries previous balances
    receipt = await pay(client, f, f.students[1], TUITION)
    r = await client.post(
        f"{F}/payments/{receipt['id']}/reverse", headers=f.h, json={"reason": "bounced"}
    )
    assert r.status_code == 201, r.text
    await pay(client, f, f.students[2], TUITION)
    return f


async def _boss(owner: AsyncEngine, school: School) -> UUID:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        return await _user(conn, "principal")


async def rows(owner: AsyncEngine, school: School, sql: str, **p: object) -> list[Any]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        result = await conn.execute(text(sql), p)
        return list(result) if result.returns_rows else []


async def tamper(owner: AsyncEngine, school: School, *statements: str, **p: object) -> None:
    """As the owner with the ledger triggers off, all in one transaction."""
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        for table in LEDGER:
            await conn.execute(text(f"ALTER TABLE {table} DISABLE TRIGGER USER"))
        for sql in statements:
            await conn.execute(text(sql), {k: v for k, v in p.items() if f":{k}" in sql})
        for table in LEDGER:
            await conn.execute(text(f"ALTER TABLE {table} ENABLE TRIGGER USER"))


async def one_value(owner: AsyncEngine, school: School, sql: str, **p: object) -> Any:
    return (await rows(owner, school, sql, **p))[0][0]


async def found(owner: AsyncEngine, school: School) -> set[tuple[str, UUID, int, int]]:
    """The findings of the school's latest run."""
    return {
        (r.kind, r.record, r.expected, r.found)
        for r in await rows(
            owner,
            school,
            "SELECT kind, coalesce(challan_id, payment_id) AS record, expected, found"
            " FROM fee_integrity_findings WHERE run_id = (SELECT id FROM fee_integrity_runs"
            " ORDER BY started_at DESC LIMIT 1)",
        )
    }


async def api_check(client: httpx.AsyncClient, f: Fees) -> dict[str, Any]:
    r = await client.get(f"{F}/integrity", headers=f.h)
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


# The records of a `ledger` school that the plants change.
PART = (  # the part-paid challan (discounted, month-1)
    "(SELECT challan_id FROM payment_allocations WHERE amount_minor = 1000)"
)
PART_PAYMENT = "(SELECT id FROM payments WHERE amount_minor = 1000)"
REVERSAL = "(SELECT id FROM payments WHERE reverses_payment_id IS NOT NULL)"
LINE = (
    "(SELECT challan_id FROM fee_challan_items WHERE adjustment_id IS NOT NULL"
    " ORDER BY challan_id LIMIT 1)"
)


async def test_clean_ledger_has_no_findings(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a = two_schools[0]
    f = await ledger(client, owner_engine, a)
    never = await api_check(client, f)
    assert (never["latest"], never["last_completed"], never["stale"]) == (None, None, True)

    # a void challan, and a discount ended after it was used, are fine too
    unpaid = await one_value(
        owner_engine,
        a,
        "SELECT id FROM fee_challans c WHERE student_id = :s AND period = :p",
        s=f.students[1],
        p=f.period,
    )
    r = await client.post(f"{F}/challans/{unpaid}/void", headers=f.h, json={"reason": "wrong"})
    assert r.status_code == 200, r.text
    discount = await one_value(owner_engine, a, "SELECT id FROM student_fee_adjustments")
    r = await client.post(f"{F}/discounts/{discount}/end", headers=f.h, json={"reason": "left"})
    assert r.status_code == 200, r.text

    outcome = await integrity.check_school(app_engine, a.id)
    assert (outcome.status, outcome.mismatches) == ("ok", 0)
    body = await api_check(client, f)
    assert body["latest"] == body["last_completed"]
    assert (body["latest"]["status"], body["stale"], body["total"]) == ("ok", False, 0)
    assert (body["latest"]["challans_checked"], body["latest"]["payments_checked"]) == (6, 4)


# name -> (statements, the findings expected: kind, record query, expected, found)
Plant = tuple[tuple[str, ...], tuple[tuple[str, str, str, str], ...]]
_TOTAL = "SELECT total_minor FROM fee_challans WHERE id = "
_AMOUNT = "SELECT amount_minor FROM payments WHERE id = "
PLANTS: dict[str, Plant] = {
    "challan_total": (
        (f"UPDATE fee_challans SET total_minor = total_minor + 7 WHERE id = {PART}",),
        (("challan_total", PART, f"{_TOTAL}{PART}", f"{_TOTAL}{PART}"),),
    ),
    "over_paid": (
        (
            "DELETE FROM fee_challan_items WHERE adjustment_id IS NOT NULL"
            f" AND challan_id = {PART}",
            f"UPDATE fee_challan_items SET amount_minor = 400 WHERE challan_id = {PART}",
            f"UPDATE fee_challans SET total_minor = 400 WHERE id = {PART}",
        ),
        (
            ("over_paid", PART, "SELECT 400", "SELECT 1000"),
            # the next challan printed more than this one now totals
            (
                "previous_balance",
                f"(SELECT challan_id FROM fee_challan_previous WHERE source_challan_id = {PART})",
                "SELECT 400",
                f"SELECT {TUITION - TUITION // 10 - 1000}",
            ),
        ),
    ),
    "void_paid": (
        (
            "UPDATE fee_challans SET voided_at = now(), voided_by = created_by,"
            f" void_reason = 'sql' WHERE id = {PART}",
        ),
        (("void_paid", PART, "SELECT 0", "SELECT 1000"),),
    ),
    "payment_allocations": (
        (f"UPDATE payments SET amount_minor = 1005 WHERE id = {PART_PAYMENT}",),
        (("payment_allocations", PART_PAYMENT, "SELECT 1005", "SELECT 1000"),),
    ),
    "allocation_student": (
        (
            "UPDATE payments SET student_id = (SELECT id FROM students s WHERE s.id <>"
            f" payments.student_id LIMIT 1) WHERE id = {PART_PAYMENT}",
        ),
        (("allocation_student", PART_PAYMENT, "SELECT 0", "SELECT 1000"),),
    ),
    "negative_paid": (
        (f"UPDATE payment_allocations SET amount_minor = -1000 WHERE payment_id = {PART_PAYMENT}",),
        (
            ("negative_paid", PART, "SELECT 0", "SELECT -1000"),
            ("allocation_sign", PART_PAYMENT, "SELECT 0", "SELECT 1000"),
            ("payment_allocations", PART_PAYMENT, "SELECT 1000", "SELECT -1000"),
        ),
    ),
    "discount_line": (
        (
            "UPDATE fee_challan_items SET amount_minor = amount_minor - 1"
            f" WHERE adjustment_id IS NOT NULL AND challan_id = {LINE}",
            f"UPDATE fee_challans SET total_minor = total_minor - 1 WHERE id = {LINE}",
        ),
        (("discount_line", LINE, f"SELECT -{TUITION // 10}", f"SELECT -{TUITION // 10 + 1}"),),
    ),
    "previous_balance": (
        (
            "UPDATE fee_challan_previous SET balance_minor = 999999999 WHERE challan_id ="
            " (SELECT challan_id FROM fee_challan_previous ORDER BY id LIMIT 1)",
        ),
        (
            (
                "previous_balance",
                "(SELECT challan_id FROM fee_challan_previous ORDER BY id LIMIT 1)",
                "SELECT c.total_minor FROM fee_challan_previous v JOIN fee_challans c ON"
                " c.id = v.source_challan_id ORDER BY v.id LIMIT 1",
                "SELECT 999999999",
            ),
        ),
    ),
    "reversal_mirror": (
        (f"UPDATE payments SET method = 'bank' WHERE id = {REVERSAL}",),
        (("reversal_mirror", REVERSAL, f"{_AMOUNT}{REVERSAL}", f"{_AMOUNT}{REVERSAL}"),),
    ),
}


@pytest.mark.parametrize("name", PLANTS)
async def test_planted_mismatch_is_found(
    name: str,
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    caplog: pytest.LogCaptureFixture,
) -> None:
    a, b = two_schools
    f = await ledger(client, owner_engine, a)
    other = await setup_fees(client, owner_engine, b)
    await generate(client, other)
    statements, expected = PLANTS[name]
    # before tampering: some plants change what these queries select by
    records = [await one_value(owner_engine, a, f"SELECT {record}") for _, record, _, _ in expected]
    await tamper(owner_engine, a, *statements)
    want = set()
    for (kind, _, expected_sql, found_sql), record in zip(expected, records, strict=True):
        want.add(
            (
                kind,
                record,
                await one_value(owner_engine, a, expected_sql),
                await one_value(owner_engine, a, found_sql),
            )
        )

    with caplog.at_level(logging.ERROR, logger="app.fees.integrity"):
        outcome = await integrity.check_school(app_engine, a.id)
    assert (await integrity.check_school(app_engine, b.id)).status == "ok"
    got = await found(owner_engine, a)
    assert outcome.status == "mismatch" and outcome.mismatches == len(got)
    # challan_total: expected is the sum of the lines, 7 below the planted total
    if name == "challan_total":
        kind, record, total, _ = want.pop()
        want = {(kind, record, total - 7, total)}
    assert got == want

    [line] = [r.getMessage() for r in caplog.records]
    logged = json.loads(line)
    assert logged["event"] == "fee_integrity_mismatch" and logged["mismatches"] == len(want)
    assert set(logged) == {"event", "tenant_id", "run_id", "mismatches", "kinds"}

    body = await api_check(client, f)
    assert (body["latest"]["status"], body["total"]) == ("mismatch", len(want))
    assert {x["kind"] for x in body["findings"]} == {k for k, *_ in want}
    for x in body["findings"]:
        assert (x["challan_no"] is None) != (x["receipt_no"] is None)
    # the other school sees only its own, clean, result
    theirs = await api_check(client, other)
    assert (theirs["latest"]["status"], theirs["findings"]) == ("ok", [])


async def test_reversal_allocations_and_second_reversal(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a = two_schools[0]
    f = await ledger(client, owner_engine, a)
    reversal = await one_value(owner_engine, a, f"SELECT {REVERSAL}")
    original = await one_value(
        owner_engine, a, "SELECT reverses_payment_id FROM payments WHERE id = :r", r=reversal
    )
    # the reversal takes the money back from another challan of the same student
    await tamper(
        owner_engine,
        a,
        "UPDATE payment_allocations x SET challan_id = (SELECT c.id FROM fee_challans c WHERE"
        " c.student_id = :s AND c.id <> x.challan_id LIMIT 1) WHERE payment_id = :r",
        s=UUID(f.students[1]),
        r=reversal,
    )
    await integrity.check_school(app_engine, a.id)
    got = await found(owner_engine, a)
    assert ("reversal_allocations", reversal, 0, 2 * TUITION) in got
    assert {k for k, *_ in got} <= {"reversal_allocations", "negative_paid"}

    # a second reversal: only possible with the unique constraint gone
    second = uuid4()
    try:
        await tamper(
            owner_engine,
            a,
            "ALTER TABLE payments DROP CONSTRAINT payments_one_reversal",
            "INSERT INTO payments (id, receipt_no, student_id, method, amount_minor,"
            " received_by, reverses_payment_id, reason, created_at, created_by, updated_at,"
            " updated_by) SELECT :n, 'R-twice', student_id, method, amount_minor, received_by,"
            " reverses_payment_id, reason, now(), created_by, now(), updated_by"
            " FROM payments WHERE id = :r",
            n=second,
            r=reversal,
        )
        await integrity.check_school(app_engine, a.id)
        assert ("reversed_twice", original, 1, 2) in await found(owner_engine, a)
    finally:
        await tamper(
            owner_engine,
            a,
            "DELETE FROM fee_integrity_findings",
            "DELETE FROM payments WHERE id = :n",
            "ALTER TABLE payments ADD CONSTRAINT payments_one_reversal"
            " UNIQUE (tenant_id, reverses_payment_id)",
            n=second,
        )


async def test_money_moving_during_the_check_is_no_false_alarm(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A payment, a reversal and a generation commit between the check's first and second
    query: they are not blocked, and the check still sees one consistent ledger."""
    a = two_schools[0]
    f = await ledger(client, owner_engine, a)
    execute = AsyncConnection.execute
    moved = False

    async def hooked(self: AsyncConnection, statement: Any, *args: Any, **kw: Any) -> Any:
        nonlocal moved
        result = await execute(self, statement, *args, **kw)
        if not moved and "items AS" in str(statement):
            moved = True
            receipt = await pay(client, f, f.students[0], 500)
            r = await client.post(
                f"{F}/payments/{receipt['id']}/reverse", headers=f.h, json={"reason": "x"}
            )
            assert r.status_code == 201, r.text
            await pay(client, f, f.students[2], 700)
            await generate(client, f, period=f.month(-1))
        return result

    monkeypatch.setattr(AsyncConnection, "execute", hooked)
    assert (await integrity.check_school(app_engine, a.id)).status == "ok"
    monkeypatch.undo()
    assert moved
    run = (await api_check(client, f))["latest"]
    assert (run["challans_checked"], run["payments_checked"]) == (6, 4)  # the snapshot
    assert len((await history(client, f, f.students[0]))["challans"]) == 3
    assert (await integrity.check_school(app_engine, a.id)).status == "ok"
    assert (await api_check(client, f))["latest"]["payments_checked"] == 7


async def test_busy_module_off_failed_and_stale(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    a, b = two_schools
    f = await setup_fees(client, owner_engine, a)
    count = "SELECT count(*) FROM fee_integrity_runs"

    # another process is checking this school: nothing is doubled
    async with app_engine.begin() as conn:
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended('fee_check:' || :t, 0))"),
            {"t": str(a.id)},
        )
        assert (await integrity.check_school(app_engine, a.id)).status == "busy"
    assert await one_value(owner_engine, a, count) == 0

    # module off: skipped, nothing recorded, API refuses
    assert (await integrity.check_school(app_engine, b.id)).status == "off"
    assert await one_value(owner_engine, b, count) == 0
    r = await client.get(f"{F}/integrity", headers=_h(b))
    assert r.status_code == 403 and r.json()["detail"] == "module not enabled"

    # one school fails, the others are still checked
    await enable(owner_engine, b)
    real = integrity._check

    async def broken(engine: AsyncEngine, tenant_id: UUID) -> integrity.Outcome:
        if tenant_id == a.id:
            raise ValueError("Ali Khan 0300-1234567")
        return await real(engine, tenant_id)

    monkeypatch.setattr(integrity, "_check", broken)
    with caplog.at_level(logging.ERROR, logger="app.fees.integrity"):
        outcomes = {o.tenant_id: o.status for o in await integrity.check_all(app_engine)}
    assert (outcomes[a.id], outcomes[b.id]) == ("failed", "ok")
    [line] = [r.getMessage() for r in caplog.records if str(a.id) in r.getMessage()]
    assert "Ali" not in line and json.loads(line)["error"] == "ValueError"
    body = await api_check(client, f)
    assert (body["latest"]["status"], body["last_completed"], body["stale"]) == (
        "failed",
        None,
        True,
    )
    monkeypatch.undo()

    # a completed check older than 48 hours is stale, never OK
    await rows(
        owner_engine,
        a,
        "INSERT INTO fee_integrity_runs (started_at, finished_at, status, challans_checked,"
        " payments_checked, mismatch_count) VALUES (now() - interval '49 hours',"
        " now() - interval '49 hours', 'ok', 0, 0, 0)",
    )
    body = await api_check(client, f)
    assert (body["last_completed"]["status"], body["stale"]) == ("ok", True)


async def test_only_whole_school_fee_viewers(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a = two_schools[0]
    await setup_fees(client, owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        allowed = await _user(conn, "accountant")
        denied = [
            await _user(conn, "accountant", a.branch_ids[0]),
            await _user(conn, "principal", a.branch_ids[0]),
            await _user(conn, "teacher"),
        ]
    assert (await client.get(f"{F}/integrity", headers=_h(a, allowed))).status_code == 200
    for user in denied:
        assert (await client.get(f"{F}/integrity", headers=_h(a, user))).status_code == 403


async def test_platform_sees_counts_only(
    client: httpx.AsyncClient,
    platform: httpx.AsyncClient,  # noqa: F811
    admin: Admin,  # noqa: F811
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    await ledger(client, owner_engine, a)
    await tamper(
        owner_engine, a, f"UPDATE payments SET amount_minor = 1005 WHERE id = {PART_PAYMENT}"
    )
    headers = await sign_in(platform, admin)

    async def listed(school: School) -> Any:
        r = await platform.get(f"{P}/schools", headers=headers, params={"q": school.slug})
        assert r.status_code == 200, r.text
        detail = await platform.get(f"{P}/schools/{school.id}", headers=headers)
        assert detail.json()["fee_check"] == r.json()["items"][0]["fee_check"]
        return r.json()["items"][0]["fee_check"]

    assert await listed(b) is None  # fees off
    assert await listed(a) == {
        "status": "never",
        "last_checked_at": None,
        "stale": True,
        "mismatch_count": 0,
        "challans_checked": 0,
        "payments_checked": 0,
    }
    await integrity.check_school(app_engine, a.id)
    got = await listed(a)
    assert (got["status"], got["mismatch_count"], got["stale"]) == ("mismatch", 1, False)
    assert (got["challans_checked"], got["payments_checked"]) == (6, 4)

    engine = create_engine(get_platform_settings().platform_database_url.get_secret_value())
    try:
        for sql in (
            "SELECT expected FROM fee_integrity_findings",
            "SELECT count(*) FROM fee_integrity_findings",
            "SELECT created_by FROM fee_integrity_runs",
            "DELETE FROM fee_integrity_runs",
            "SELECT fee_check_school_ids()",
        ):
            with pytest.raises(DBAPIError, match="permission denied"):
                async with engine.begin() as conn:
                    await conn.execute(text(sql))
    finally:
        await engine.dispose()


async def test_worker_and_cli(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a = two_schools[0]
    await setup_fees(client, owner_engine, a)
    [job] = WorkerSettings.cron_jobs
    assert (job.hour, job.minute, str(WorkerSettings.timezone)) == (2, 0, "Asia/Karachi")
    assert (await fee_integrity_check({"engine": app_engine}))["ok"] >= 1
    for school in (a.host, str(a.id)):
        [outcome] = await run_cli(school)
        assert (outcome.tenant_id, outcome.status) == (a.id, "ok")
    assert a.id in {o.tenant_id for o in await run_cli(None)}
    for unknown in ("nope.localhost", str(uuid4())):
        with suppress(SystemExit):
            await run_cli(unknown)
            pytest.fail("unknown school accepted")
