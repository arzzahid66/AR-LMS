"""Cross-tenant leak tests (RULES R1.7) and audit rules (R3), directly against Postgres as fss_app.

If any of these fail, two schools can see or change each other's data. Do not skip them.
"""

from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

# Tables fss_app may SELECT; each must be RLS-scoped.
APP_READABLE = (
    "tenants",
    "tenant_branding",
    "tenant_modules",
    "branches",
    "users",
    "roles",
    "role_permissions",
    "user_roles",
    "academic_sessions",
)
# Academics tables (M2): empty after fixtures, filled per school by the test below.
ACADEMICS_TABLES = (
    "number_sequences",
    "classes",
    "subjects",
    "staff",
    "sections",
    "class_subjects",
    "families",
    "guardians",
    "students",
    "student_guardians",
    "enrollments",
    "student_attendance",
    "student_imports",
    "staff_attendance",
    "push_subscriptions",
    "attendance_alerts",
    "attendance_settings",
    "student_leave_requests",
)
# Auth token tables: empty after fixtures, filled per school by the token test below.
TOKEN_TABLES = ("refresh_tokens", "password_reset_tokens")
TENANT_KEY = {"tenants": "id"}


async def _ids(engine: AsyncEngine, tenant_id: UUID | None, table: str) -> set[UUID]:
    key = TENANT_KEY.get(table, "tenant_id")
    async with engine.begin() as conn:
        await set_context(conn, tenant_id)
        rows = await conn.execute(text(f"SELECT {key} FROM {table}"))  # noqa: S608 (fixed)
        return {r[0] for r in rows}


async def test_no_tenant_context_sees_zero_rows(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    for table in APP_READABLE:
        # Never set in this transaction (NULL) ...
        async with app_engine.begin() as conn:
            count = (await conn.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()  # noqa: S608
            assert count == 0, table
        # ... and explicitly empty ('' after a previous SET LOCAL on a pooled connection).
        assert await _ids(app_engine, None, table) == set(), table


async def test_tenant_sees_only_own_rows(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    for table in APP_READABLE:
        assert await _ids(app_engine, a.id, table) == {a.id}, table
        assert await _ids(app_engine, b.id, table) == {b.id}, table


async def test_auth_token_tables_are_isolated(
    app_engine: AsyncEngine, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    for school in two_schools:
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            for table in TOKEN_TABLES:
                await conn.execute(
                    text(
                        f"INSERT INTO {table} (user_id, token_hash, expires_at)"  # noqa: S608
                        " VALUES (:u, :h, now() + interval '10 minutes')"
                    ),
                    {"u": school.user_id, "h": uuid4().hex * 2},
                )
    a, b = two_schools
    for table in TOKEN_TABLES:
        assert await _ids(app_engine, None, table) == set(), table
        assert await _ids(app_engine, a.id, table) == {a.id}, table
        assert await _ids(app_engine, b.id, table) == {b.id}, table


async def test_academics_tables_are_isolated(
    app_engine: AsyncEngine, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    for school in two_schools:
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)

            def q(sql: str, **p: object) -> Any:
                return conn.execute(text(sql), p)

            await q("INSERT INTO number_sequences (key, last_value) VALUES ('x', 1)")
            await q("INSERT INTO subjects (name) VALUES ('Math')")
            await q("INSERT INTO families (family_no) VALUES ('FAM-1')")
            cls = (
                await q(
                    "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 1') RETURNING id",
                    b=school.branch_ids[0],
                )
            ).scalar_one()
            staff = (
                await q(
                    "INSERT INTO staff (branch_id, employee_no, name)"
                    " VALUES (:b, 'E1', 'T') RETURNING id",
                    b=school.branch_ids[0],
                )
            ).scalar_one()
            sec = (
                await q(
                    "INSERT INTO sections (class_id, name, class_teacher_id)"
                    " VALUES (:c, 'A', :t) RETURNING id",
                    c=cls,
                    t=staff,
                )
            ).scalar_one()
            await q(
                "INSERT INTO class_subjects (class_id, subject_id) SELECT :c, id FROM subjects",
                c=cls,
            )
            fam = (await q("SELECT id FROM families")).scalar_one()
            g = (
                await q(
                    "INSERT INTO guardians (family_id, first_name, relation)"
                    " VALUES (:f, 'G', 'father') RETURNING id",
                    f=fam,
                )
            ).scalar_one()
            st = (
                await q(
                    "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
                    " VALUES (:b, 'A-1', :f, 'S') RETURNING id",
                    b=school.branch_ids[0],
                    f=fam,
                )
            ).scalar_one()
            await q(
                "INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)",
                s=st,
                g=g,
            )
            await q(
                "INSERT INTO enrollments (student_id, session_id, section_id)"
                " SELECT :s, id, :sec FROM academic_sessions",
                s=st,
                sec=sec,
            )
            await q(
                "INSERT INTO student_attendance"
                " (enrollment_id, section_id, date, status, marked_by, marked_at)"
                " SELECT id, section_id, current_date, 'P', :u, now() FROM enrollments",
                u=school.user_id,
            )
            await q(
                "INSERT INTO student_imports (branch_id, session_id, file_sha256, row_count, rows)"
                " SELECT :b, id, 'x', 0, '[]' FROM academic_sessions",
                b=school.branch_ids[0],
            )
            await q(
                "INSERT INTO staff_attendance"
                " (staff_id, branch_id, date, status, marked_by, marked_at)"
                " SELECT id, branch_id, current_date, 'P', :u, now() FROM staff",
                u=school.user_id,
            )
            await q(
                "INSERT INTO push_subscriptions"
                " (user_id, token_version, endpoint, endpoint_hash, p256dh, auth)"
                " VALUES (:u, 0, 'e', 'h', 'p', 'a')",
                u=school.user_id,
            )
            await q(
                "INSERT INTO attendance_alerts (student_id, date, user_id, status, due_at)"
                " SELECT id, current_date, :u, 'P', now() FROM students",
                u=school.user_id,
            )
            await q("INSERT INTO attendance_settings (undo_minutes) VALUES (5)")
            await q(
                "INSERT INTO student_leave_requests (student_id, from_date, to_date, reason)"
                " SELECT id, current_date, current_date, 'fever' FROM students"
            )
    a, b = two_schools
    for table in ACADEMICS_TABLES:
        assert await _ids(app_engine, None, table) == set(), table
        assert await _ids(app_engine, a.id, table) == {a.id}, table
        assert await _ids(app_engine, b.id, table) == {b.id}, table
    # A row can't point at another school's row, even by id (composite FK).
    with pytest.raises(DBAPIError):
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("INSERT INTO classes (branch_id, name) VALUES (:b, 'Sneaky')"),
                {"b": b.branch_ids[0]},
            )


async def test_cannot_update_other_tenants_rows(
    app_engine: AsyncEngine, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    async with app_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        res = await conn.execute(
            text("UPDATE branches SET name = 'hijacked' WHERE id = :id"), {"id": b.branch_ids[0]}
        )
        assert res.rowcount == 0
        res = await conn.execute(text("UPDATE branches SET name = 'hijacked-all'"))
        assert res.rowcount == len(a.branch_ids)  # only A's own rows
    async with owner_engine.begin() as conn:
        await set_context(conn, b.id)
        names = {r[0] for r in await conn.execute(text("SELECT name FROM branches"))}
    assert not any(n.startswith("hijacked") for n in names)


async def test_cannot_insert_or_move_rows_into_other_tenant(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    with pytest.raises(DBAPIError, match="row-level security"):
        async with app_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("INSERT INTO branches (tenant_id, name) VALUES (:t, 'sneaky')"), {"t": b.id}
            )
    with pytest.raises(DBAPIError, match="row-level security"):
        async with app_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE branches SET tenant_id = :t WHERE id = :id"),
                {"t": b.id, "id": a.branch_ids[1]},
            )
    # tenant_id defaults from the context, so an insert without it lands in A.
    async with app_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        new_tid = (
            await conn.execute(
                text("INSERT INTO branches (name) VALUES ('defaulted') RETURNING tenant_id")
            )
        ).scalar_one()
    assert new_tid == a.id


async def test_insert_without_tenant_context_fails(app_engine: AsyncEngine) -> None:
    with pytest.raises(DBAPIError):
        async with app_engine.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            await conn.execute(text("INSERT INTO branches (name) VALUES ('orphan')"))


async def test_app_cannot_delete_or_write_control_tables(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    statements = [
        "DELETE FROM branches",
        "UPDATE tenants SET status = 'active'",
        "UPDATE tenant_modules SET enabled = true",
        "INSERT INTO tenant_domains (tenant_id, host) VALUES (current_setting('app.tenant_id')"
        "::uuid, 'evil.localhost')",
        "SELECT * FROM tenant_domains",
        "DELETE FROM users",
        "DELETE FROM refresh_tokens",
        "DELETE FROM password_reset_tokens",
    ]
    for sql in statements:
        with pytest.raises(DBAPIError, match="permission denied"):
            async with app_engine.begin() as conn:
                await set_context(conn, a.id, TEST_USER_ID)
                await conn.execute(text(sql))


async def test_same_connection_back_to_back_does_not_leak(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """PgBouncer transaction mode reuses server connections: context must die with the tx.
    Without PgBouncer (CI) this is literally one server connection; through it, one client one."""
    a, b = two_schools
    async with app_engine.connect() as conn:
        for tenant, expected in ((a, a.branch_ids), (b, b.branch_ids)):
            async with conn.begin():
                await set_context(conn, tenant.id)
                got = {r[0] for r in await conn.execute(text("SELECT id FROM branches"))}
                assert got == set(expected)
        async with conn.begin():
            leftover = (
                await conn.execute(text("SELECT current_setting('app.tenant_id', true)"))
            ).scalar()
            count = (await conn.execute(text("SELECT count(*) FROM branches"))).scalar_one()
        assert leftover in (None, "")
        assert count == 0


async def test_write_without_user_is_rejected(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    for sql in (
        "INSERT INTO branches (name) VALUES ('anonymous')",
        "UPDATE branches SET name = 'anonymous'",
    ):
        with pytest.raises(DBAPIError, match="app.user_id is not set"):
            async with app_engine.begin() as conn:
                await set_context(conn, a.id, None)
                await conn.execute(text(sql))


async def test_audit_columns_and_log(
    app_engine: AsyncEngine, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    creator, editor = uuid4(), uuid4()
    async with app_engine.begin() as conn:
        await set_context(conn, a.id, creator)
        bid = (
            await conn.execute(
                text(
                    "INSERT INTO branches (name, created_by, updated_by)"
                    " VALUES ('Audit Campus', :fake, :fake) RETURNING id"
                ),
                {"fake": uuid4()},  # spoofed values are overwritten by the trigger
            )
        ).scalar_one()
    async with app_engine.begin() as conn:
        await set_context(conn, a.id, editor)
        await conn.execute(
            text("UPDATE branches SET name = 'Audit Campus 2', created_by = :fake WHERE id = :id"),
            {"id": bid, "fake": uuid4()},
        )
        row = (
            await conn.execute(
                text("SELECT created_by, updated_by FROM branches WHERE id = :id"), {"id": bid}
            )
        ).one()
        assert (row.created_by, row.updated_by) == (creator, editor)
    # fss_app may not read audit_log (R3.3: INSERT only); read it as the owner, still RLS-scoped.
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        log = (
            await conn.execute(
                text(
                    "SELECT action, actor_user_id, before ->> 'name' AS before_name,"
                    " after ->> 'name' AS after_name FROM audit_log"
                    " WHERE table_name = 'branches' AND row_id = :id ORDER BY at, action"
                ),
                {"id": str(bid)},
            )
        ).all()
    assert [(r.action, r.actor_user_id, r.before_name, r.after_name) for r in log] == [
        ("INSERT", creator, None, "Audit Campus"),
        ("UPDATE", editor, "Audit Campus", "Audit Campus 2"),
    ]
    # Under the other school's context, A's history is invisible (FORCE RLS binds the owner too).
    async with owner_engine.begin() as conn:
        await set_context(conn, b.id)
        seen = (
            await conn.execute(
                text("SELECT count(*) FROM audit_log WHERE row_id = :id"), {"id": str(bid)}
            )
        ).scalar_one()
    assert seen == 0


async def test_audit_log_is_append_only(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    for sql in (
        # T3: no direct INSERT either: rows come only from the audit_log_row() trigger,
        # so the app can't forge history (test_audit_columns_and_log shows they still appear).
        "INSERT INTO audit_log (tenant_id, actor_user_id, action, table_name)"
        " VALUES (current_setting('app.tenant_id')::uuid, gen_random_uuid(), 'DELETE', 'fees')",
        "SELECT * FROM audit_log",
        "UPDATE audit_log SET reason = 'x'",
        "DELETE FROM audit_log",
        "TRUNCATE audit_log",
    ):
        with pytest.raises(DBAPIError, match="permission denied"):
            async with app_engine.begin() as conn:
                await set_context(conn, a.id, TEST_USER_ID)
                await conn.execute(text(sql))


async def test_resolve_tenant_function(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    async with app_engine.begin() as conn:
        rows = (
            await conn.execute(text("SELECT * FROM resolve_tenant(:h)"), {"h": a.host.upper()})
        ).all()
        missing = (await conn.execute(text("SELECT * FROM resolve_tenant('nope.localhost')"))).all()
    assert [(r.tenant_id, r.status) for r in rows] == [(a.id, "active")]
    assert missing == []


async def test_fee_check_tables_are_isolated_and_append_only(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    from app.modules.fees import integrity
    from tests.test_fees_integrity import PART_PAYMENT, ledger, one_value, tamper

    a, b = two_schools
    for school in two_schools:
        f = await ledger(client, owner_engine, school)
        await tamper(
            owner_engine,
            school,
            f"UPDATE payments SET amount_minor = 1005 WHERE id = {PART_PAYMENT}",  # noqa: S608
        )
        assert (await integrity.check_school(app_engine, f.school.id)).status == "mismatch"
    for table in ("fee_integrity_runs", "fee_integrity_findings"):
        for tenant, expected in ((None, set()), (a.id, {a.id}), (b.id, {b.id})):
            async with app_engine.begin() as conn:
                await set_context(conn, tenant)
                seen = await conn.execute(text(f"SELECT tenant_id FROM {table}"))  # noqa: S608
                assert set(seen.scalars()) == expected
        for sql in (f"UPDATE {table} SET tenant_id = tenant_id", f"DELETE FROM {table}"):  # noqa: S608
            with pytest.raises(DBAPIError, match="permission denied"):
                async with app_engine.begin() as conn:
                    await set_context(conn, a.id, TEST_USER_ID)
                    await conn.execute(text(sql))
    # a finding cannot point at another school's challan
    their = await one_value(owner_engine, b, "SELECT id FROM fee_challans LIMIT 1")
    with pytest.raises(DBAPIError, match="foreign key"):
        async with app_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO fee_integrity_findings (run_id, kind, challan_id, expected,"
                    " found) SELECT id, 'x', :c, 0, 0 FROM fee_integrity_runs"
                ),
                {"c": their},
            )


# Explicit allow-lists for the catalog tests. Adding to them needs a security review.
# Control tables without a tenant_id column (RLS on their own key instead).
NO_TENANT_ID_ALLOWED = {"tenants"}
# Routing tables read by the SECURITY DEFINER resolver: may also have `owner_resolve`
# (FOR SELECT TO fss_owner). No other table may have any policy but tenant_isolation.
OWNER_RESOLVE_TABLES = {"tenants", "tenant_domains"}
# Unique keys that are global on purpose: one host routes to exactly one school.
GLOBAL_UNIQUE_ALLOWED = {"tenant_domains_host_key"}
DEFINER_ALLOWED = {
    "resolve_tenant",
    "audit_log_row",
    "enabled_feature_flags",
    "fee_check_school_ids",
}


async def test_every_tenant_table_has_forced_rls(app_engine: AsyncEngine) -> None:
    """R1.7: every table with tenant_id, every allow-listed control table and every relation
    fss_app can touch must have ENABLE + FORCE RLS and a tenant_isolation policy (for all
    roles and commands). A relation fss_app can touch must have tenant_id or be allow-listed.
    The only other policy allowed is owner_resolve (SELECT, TO fss_owner) on routing tables."""
    async with app_engine.connect() as conn:
        tables = (
            await conn.execute(
                text(
                    "SELECT c.relname, c.relkind::text AS relkind,"
                    " c.relrowsecurity, c.relforcerowsecurity,"
                    " EXISTS (SELECT 1 FROM pg_attribute t WHERE t.attrelid = c.oid"
                    "   AND t.attname = 'tenant_id' AND NOT t.attisdropped) AS has_tenant_id,"
                    " (has_table_privilege('fss_app', c.oid,"
                    "   'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')"
                    "  OR has_any_column_privilege('fss_app', c.oid,"
                    "   'SELECT,INSERT,UPDATE,REFERENCES')) AS app_access"
                    " FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace"
                    " WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')"
                )
            )
        ).all()
        policies = (
            await conn.execute(
                text(
                    "SELECT tablename, policyname, cmd, roles::text[] AS roles, qual, with_check"
                    " FROM pg_policies WHERE schemaname = 'public'"
                )
            )
        ).all()
    scoped = [
        t for t in tables if t.has_tenant_id or t.relname in NO_TENANT_ID_ALLOWED or t.app_access
    ]
    assert {t.relname for t in scoped} >= set(APP_READABLE) | {"tenant_domains", "audit_log"}
    for t in scoped:
        if t.app_access:
            assert t.has_tenant_id or t.relname in NO_TENANT_ID_ALLOWED, (
                f"{t.relname}: fss_app has access but there is no tenant_id (not allow-listed)"
            )
        assert t.relkind in ("r", "p"), f"{t.relname}: relkind {t.relkind} can't carry RLS"
        assert t.relrowsecurity, f"{t.relname}: RLS not enabled"
        assert t.relforcerowsecurity, f"{t.relname}: RLS not forced"
        mine = [p for p in policies if p.tablename == t.relname]
        iso = [p for p in mine if p.policyname == "tenant_isolation"]
        assert iso, f"{t.relname}: no tenant_isolation policy"
        assert (iso[0].cmd, iso[0].roles) == ("ALL", ["public"]), t.relname
        assert "app.tenant_id" in iso[0].qual and "app.tenant_id" in iso[0].with_check
        for p in mine:
            if p.policyname == "tenant_isolation":
                continue
            assert t.relname in OWNER_RESOLVE_TABLES, (
                f"{t.relname}.{p.policyname}: school tables may only have tenant_isolation"
            )
            assert (p.policyname, p.cmd, p.roles) == ("owner_resolve", "SELECT", ["fss_owner"]), (
                f"{t.relname}.{p.policyname}: {p.cmd} {p.roles}"
            )


async def test_no_views_in_public(app_engine: AsyncEngine) -> None:
    """A view runs as its owner, so it could read across schools (e.g. via owner_resolve)."""
    async with app_engine.connect() as conn:
        views = (
            await conn.execute(
                text(
                    "SELECT c.relname FROM pg_class c"
                    " JOIN pg_namespace n ON n.oid = c.relnamespace"
                    " WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')"
                )
            )
        ).scalars()
        assert list(views) == []


async def test_unique_keys_start_with_tenant_id(app_engine: AsyncEngine) -> None:
    """R1.6: uniqueness is per school. A global unique key on a school table is a
    cross-school existence oracle and a cross-school de-duplication."""
    async with app_engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT c.relname AS table_name, ic.relname AS index_name,"
                    " a.attname AS first_column"
                    " FROM pg_index i"
                    " JOIN pg_class c ON c.oid = i.indrelid"
                    " JOIN pg_namespace n ON n.oid = c.relnamespace"
                    " JOIN pg_class ic ON ic.oid = i.indexrelid"
                    " LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]"
                    " WHERE n.nspname = 'public' AND i.indisunique"
                    " AND EXISTS (SELECT 1 FROM pg_attribute t WHERE t.attrelid = c.oid"
                    "   AND t.attname = 'tenant_id' AND NOT t.attisdropped)"
                )
            )
        ).all()
    assert rows, "expected unique indexes on school tables"
    bad = [
        f"{r.table_name}.{r.index_name} starts with {r.first_column}"
        for r in rows
        if r.first_column != "tenant_id" and r.index_name not in GLOBAL_UNIQUE_ALLOWED
    ]
    assert bad == []


async def test_functions_not_executable_by_public(app_engine: AsyncEngine) -> None:
    async with app_engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT p.proname, p.prosecdef, p.proconfig,"
                    " pg_get_userbyid(p.proowner) AS owner,"
                    " has_function_privilege('fss_app', p.oid, 'EXECUTE') AS app_exec,"
                    " EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f',"
                    "   p.proowner))) x WHERE x.grantee = 0) AS public_exec"
                    " FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace"
                    " WHERE n.nspname = 'public'"
                )
            )
        ).all()
    by_name = {r.proname: r for r in rows}
    assert {"uuidv7", "resolve_tenant", "audit_stamp", "audit_log_row"} <= set(by_name)
    for r in rows:
        assert not r.public_exec, f"{r.proname} is executable by PUBLIC"
        assert any(c.startswith("search_path=") for c in r.proconfig or []), r.proname
        if r.prosecdef:
            assert r.proname in DEFINER_ALLOWED, f"unexpected SECURITY DEFINER {r.proname}"
            assert r.owner == "fss_owner", f"{r.proname} owned by {r.owner}"
    assert {n for n, r in by_name.items() if r.app_exec} == {
        "uuidv7",
        "resolve_tenant",
        "enabled_feature_flags",
        "fee_discount_within_limit",  # invoker rights: RLS keeps it in the school
        "fee_check_school_ids",  # school ids only, for the nightly check (migration 0015)
    }
