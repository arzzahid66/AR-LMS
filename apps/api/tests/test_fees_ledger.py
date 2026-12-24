"""The ledger rules as the database enforces them, written directly as fss_app (RULES R4),
and the fee tables' part of the cross-tenant leak test."""

import asyncio
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_fees_api import TUITION, Fees, generate, pay, setup_fees

pytestmark = pytest.mark.anyio

TABLES = (
    "fee_heads",
    "fee_structures",
    "fee_challans",
    "fee_challan_items",
    "payments",
    "payment_allocations",
)


async def _refused(
    engine: AsyncEngine, f: Fees, match: str, *statements: str, **params: object
) -> None:
    """The statements as one app transaction must fail (some only at commit)."""
    with pytest.raises(DBAPIError, match=match):
        async with engine.begin() as conn:
            await set_context(conn, f.school.id, f.school.user_id)
            for sql in statements:
                await conn.execute(text(sql), params)


async def _scalar(conn: AsyncConnection, sql: str, **params: object) -> UUID:
    return UUID(str((await conn.execute(text(sql), params)).scalar_one()))


async def test_fee_tables_are_isolated(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    for school in two_schools:
        f = await setup_fees(client, owner_engine, school)
        await generate(client, f)
        await pay(client, f, f.students[0], 100)
    a, b = two_schools
    for table in TABLES:
        for who in (None, *two_schools):
            async with app_engine.begin() as conn:
                await set_context(conn, who.id if who else None)
                rows = await conn.execute(text(f"SELECT DISTINCT tenant_id FROM {table}"))  # noqa: S608
                assert {r[0] for r in rows} == ({who.id} if who else set()), table
    # composite keys: school A cannot point at school B's rows, even by id
    async with owner_engine.begin() as conn:
        await set_context(conn, b.id)
        other = await _scalar(conn, "SELECT id FROM fee_heads WHERE name = 'Tuition'")
    with pytest.raises(DBAPIError, match="foreign key"):
        async with app_engine.begin() as conn:
            await set_context(conn, a.id, a.user_id)
            await conn.execute(
                text(
                    "INSERT INTO fee_structures (session_id, class_id, fee_head_id, amount_minor)"
                    " SELECT s.id, c.id, :h, 1 FROM academic_sessions s, classes c LIMIT 1"
                ),
                {"h": other},
            )


async def test_app_cannot_change_or_delete_the_ledger(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f)
    await pay(client, f, f.students[0], 100)
    for sql in (
        *(f"DELETE FROM {t}" for t in TABLES),  # noqa: S608
        *(f"TRUNCATE {t}" for t in TABLES),
        "UPDATE fee_challan_items SET amount_minor = 1",
        "UPDATE payments SET amount_minor = 1",
        "UPDATE payments SET reason = 'x'",
        "UPDATE payment_allocations SET amount_minor = 1",
        "UPDATE fee_challans SET total_minor = 1",
        "UPDATE fee_challans SET due_date = due_date + 1",
        "UPDATE fee_challans SET student_id = student_id",
    ):
        await _refused(app_engine, f, "permission denied", sql)


async def test_database_refuses_bad_ledger_rows(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f)
    first = await pay(client, f, f.students[0], 100)
    await generate(client, f, period=f.month(1))  # a second challan this payment didn't touch
    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id)
        other = await _scalar(
            conn,
            "SELECT id FROM fee_challans WHERE student_id = :s AND period = :m",
            s=f.students[0],
            m=f.month(1),
        )
        ids = {
            name: await _scalar(
                conn,
                "SELECT id FROM fee_challans WHERE student_id = :s AND period = :m",
                s=student,
                m=f.period,
            )
            for name, student in zip(("mine", "theirs", "third"), f.students, strict=True)
        }
    p: dict[str, object] = {
        **ids,
        "other": other,
        "s": f.students[0],
        "s2": f.students[1],
        "u": f.school.user_id,
        "paid": first["id"],
        "new": uuid4(),
        "t": TUITION,
    }

    def payment(amount: str, student: str = ":s", extra: str = "NULL, NULL") -> str:
        return (
            "INSERT INTO payments (id, receipt_no, student_id, method, amount_minor,"  # noqa: S608
            " received_by, reverses_payment_id, reason, idempotency_key)"
            f" VALUES (:new, 'X-1', {student}, 'cash', {amount}, :u, {extra},"
            " gen_random_uuid())"
        )

    def allocate(challan: str, amount: str, to: str = ":new") -> str:
        return (
            "INSERT INTO payment_allocations (payment_id, challan_id, amount_minor)"  # noqa: S608
            f" VALUES ({to}, {challan}, {amount})"
        )

    for match, statements in (
        # payment without (all of) its allocations
        ("do not add up", [payment("500")]),
        ("do not add up", [payment("500"), allocate(":mine", "499")]),
        # over-payment, and another student's challan
        ("over-paid", [payment(":t"), allocate(":mine", ":t")]),
        ("another student", [payment("5"), allocate(":theirs", "5")]),
        ("signs differ", [payment("5"), allocate(":mine", "-5")]),
        # later additions to a settled payment, including a balanced "move"
        ("do not add up", [allocate(":other", "5", ":paid")]),
        ("signs differ", [allocate(":other", "-5", ":paid")]),
        # reversal that is not an exact mirror
        ("mirror an original", [payment("-99", extra=":paid, 'r'")]),
        ("mirror an original", [payment("-100", ":s2", ":paid, 'r'")]),
        ("do not add up", [payment("-100", extra=":paid, 'r'")]),
        (
            "mirror the original",
            [payment("-100", extra=":paid, 'r'"), allocate(":mine", "-99")],
        ),
        ("payments_kind", [payment("-100", extra=":paid, '  '")]),
        ("payments_kind", [payment("-100")]),
        # challans: items fixed at issue; void only when unpaid, with a reason
        (
            "does not match its items",
            [
                "INSERT INTO fee_challan_items (challan_id, fee_head_id, description,"
                " amount_minor) SELECT :mine, id, 'extra', 1 FROM fee_heads"
                " WHERE name = 'Exam'"
            ],
        ),
        (
            "does not match its items",
            [
                "INSERT INTO fee_challans (challan_no, student_id, session_id, section_id,"
                " period, issue_date, due_date, total_minor) SELECT 'X-9', :s, session_id,"
                " section_id, '2099-01', issue_date, due_date, 5 FROM fee_challans"
                " WHERE id = :mine"
            ],
        ),
        ("only an unpaid", ["UPDATE fee_challans SET void_reason = 'x' WHERE id = :mine"]),
        ("with a reason", ["UPDATE fee_challans SET voided_at = now() WHERE id = :theirs"]),
        ("fee_challans_void", ["UPDATE fee_challans SET void_reason = ' ' WHERE id = :theirs"]),
        (
            "void challan cannot be changed",
            [
                "UPDATE fee_challans SET void_reason = 'x' WHERE id = :theirs",
                "UPDATE fee_challans SET voided_at = NULL, voided_by = NULL,"
                " void_reason = NULL WHERE id = :theirs",
            ],
        ),
        (
            "challan is void",
            [
                "UPDATE fee_challans SET void_reason = 'x' WHERE id = :theirs",
                payment("5", ":s2"),
                allocate(":theirs", "5"),
            ],
        ),
        (
            "read committed",
            [
                "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
                payment("5"),
                allocate(":mine", "5"),
            ],
        ),
    ):
        if statements[0].startswith("SET TRANSACTION"):
            with pytest.raises(DBAPIError, match=match):
                async with app_engine.connect() as conn:
                    await conn.execution_options(isolation_level="REPEATABLE READ")
                    async with conn.begin():
                        await set_context(conn, f.school.id, f.school.user_id)
                        for sql in statements[1:]:
                            await conn.execute(text(sql), p)
            continue
        await _refused(app_engine, f, match, *statements, **p)

    # the app cannot backdate a payment or name someone else as the cashier
    async with app_engine.begin() as conn:
        await set_context(conn, f.school.id, f.school.user_id)
        await conn.execute(
            text(
                "INSERT INTO payments (id, receipt_no, student_id, method, amount_minor,"
                " received_by, received_at, idempotency_key) VALUES (:new, 'X-2', :s, 'cash', 5,"
                " :u, '2001-01-01', gen_random_uuid())"
            ),
            {**p, "u": TEST_USER_ID},
        )
        await conn.execute(text(allocate(":mine", "5")), p)
        row = (
            await conn.execute(
                text(
                    "SELECT received_by, received_at > now() - interval '1 hour' AS fresh"
                    " FROM payments WHERE id = :new"
                ),
                p,
            )
        ).one()
    assert (row.received_by, row.fresh) == (f.school.user_id, True)
    # everything written is in the audit log
    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id)
        logged = {
            r[0] for r in await conn.execute(text("SELECT DISTINCT table_name FROM audit_log"))
        }
    assert set(TABLES) <= logged


async def test_triggers_hold_for_parallel_transactions_without_app_locks(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    """Two raw transactions, no locking by the app: the second waits for the first's row lock
    and is then refused (second payment in full, and a void of a challan being paid)."""
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f)

    for student, second, match in (
        (f.students[0], "pay", "over-paid"),
        (f.students[1], "void", "only an unpaid"),
    ):
        async with owner_engine.begin() as conn:
            await set_context(conn, f.school.id)
            challan = await _scalar(
                conn, "SELECT id FROM fee_challans WHERE student_id = :s", s=student
            )

        async def pay_in_full(conn: AsyncConnection, no: str, student: str, challan: UUID) -> None:
            pid = uuid4()
            p = {"p": pid, "no": no, "s": student, "u": f.school.user_id, "t": TUITION}
            await conn.execute(
                text(
                    "INSERT INTO payments (id, receipt_no, student_id, method, amount_minor,"
                    " received_by, idempotency_key) VALUES (:p, :no, :s, 'cash', :t, :u, :p)"
                ),
                p,
            )
            await conn.execute(
                text(
                    "INSERT INTO payment_allocations (payment_id, challan_id, amount_minor)"
                    " VALUES (:p, :c, :t)"
                ),
                {**p, "c": challan},
            )

        async def other(kind: str, student: str, challan: UUID) -> None:
            async with app_engine.begin() as conn:
                await set_context(conn, f.school.id, f.school.user_id)
                if kind == "pay":
                    await pay_in_full(conn, f"B-{kind}", student, challan)
                else:
                    await conn.execute(
                        text("UPDATE fee_challans SET void_reason = 'x' WHERE id = :c"),
                        {"c": challan},
                    )

        async with app_engine.connect() as conn:
            async with conn.begin():
                await set_context(conn, f.school.id, f.school.user_id)
                await pay_in_full(conn, f"A-{second}", student, challan)
                task = asyncio.create_task(other(second, student, challan))
                done, _ = await asyncio.wait({task}, timeout=1.5)
                assert not done, "the second transaction did not wait"
        with pytest.raises(DBAPIError, match=match):
            await task


@pytest.mark.parametrize("isolation", ["REPEATABLE READ", "SERIALIZABLE"])
async def test_a_stale_snapshot_cannot_void_a_paid_challan(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    isolation: str,
) -> None:
    """Snapshot taken while unpaid, payment committed by someone else, then the void."""
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f)
    with pytest.raises(DBAPIError, match="voiding needs read committed"):
        async with app_engine.connect() as conn:
            await conn.execution_options(isolation_level=isolation)
            async with conn.begin():
                await set_context(conn, f.school.id, f.school.user_id)
                challan = await _scalar(
                    conn, "SELECT id FROM fee_challans WHERE student_id = :s", s=f.students[0]
                )
                await pay(client, f, f.students[0], 1000)
                await conn.execute(
                    text("UPDATE fee_challans SET void_reason = 'x' WHERE id = :c"),
                    {"c": challan},
                )


async def test_new_permission_and_accountant_defaults(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    async with app_engine.begin() as conn:
        await set_context(conn, a.id)
        rows = await conn.execute(
            text(
                "SELECT r.key FROM roles r JOIN role_permissions p ON p.role_id = r.id"
                " WHERE p.permission_key = 'fees.reverse'"
            )
        )
        assert {r[0] for r in rows} == {"admin", "principal"}
