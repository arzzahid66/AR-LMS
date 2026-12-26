"""Shared fixtures. DB tests need a migrated database (local: `make dev && make migrate`; CI:
the Postgres service container) and two URLs: DATABASE_URL (fss_app) and
MIGRATION_DATABASE_URL (fss_owner, used only to set up and clean up test schools)."""

import os
from collections.abc import AsyncIterator
from dataclasses import dataclass
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.config import get_settings
from app.core.db import create_engine
from app.core.passwords import hash_password
from app.core.rbac import grant_role, seed_system_roles
from app.core.tokens import create_access_token
from app.main import app

TEST_USER_ID = UUID("00000000-0000-7000-8000-0000000007e5")  # actor for fixture writes
# Every test school gets one user `staff` with this password (same username in every
# school on purpose: different people).
TEST_USERNAME = "staff"
TEST_PASSWORD = "test-pass-for-staff-42"  # noqa: S105 (test fixture)
_TEST_HASH = hash_password(TEST_PASSWORD)  # hashed once: argon2 is slow on purpose


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
async def client() -> AsyncIterator[httpx.AsyncClient]:
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            yield c


@pytest.fixture
async def app_engine() -> AsyncIterator[AsyncEngine]:
    """The runtime role, exactly as the app connects."""
    engine = create_engine(get_settings().database_url.get_secret_value())
    yield engine
    await engine.dispose()


@pytest.fixture
async def owner_engine() -> AsyncIterator[AsyncEngine]:
    url = os.environ.get("MIGRATION_DATABASE_URL", "")
    if not url:
        pytest.fail("MIGRATION_DATABASE_URL is not set (needed to create test schools)")
    engine = create_engine(url)
    yield engine
    await engine.dispose()


async def set_context(
    conn: AsyncConnection, tenant_id: UUID | None, user_id: UUID | None = None
) -> None:
    """Transaction-local tenant/user context, as the app sets it."""
    await conn.execute(
        text("SELECT set_config('app.tenant_id', :t, true), set_config('app.user_id', :u, true)"),
        {"t": str(tenant_id or ""), "u": str(user_id or "")},
    )


@dataclass(frozen=True)
class School:
    id: UUID
    slug: str
    host: str
    branch_ids: tuple[UUID, ...]
    user_id: UUID  # the `staff` user

    def headers(self) -> dict[str, str]:
        """Host + a valid access token for this school's staff user (minted directly; the
        login flow itself is covered in test_auth.py)."""
        token, _ = create_access_token(self.user_id, self.id, 0)
        return {"Host": self.host, "Authorization": f"Bearer {token}"}


async def _create_school(owner: AsyncEngine, status: str) -> School:
    tid = uuid4()
    slug = f"test-{tid.hex[:12]}"
    host = f"{slug}.localhost"
    branch_ids = (uuid4(), uuid4())
    user_id = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, tid, TEST_USER_ID)
        await conn.execute(
            text("INSERT INTO tenants (id, slug, name, status) VALUES (:id, :slug, :name, :st)"),
            {"id": tid, "slug": slug, "name": f"School {slug}", "st": status},
        )
        await conn.execute(
            text("INSERT INTO tenant_domains (tenant_id, host) VALUES (:t, :h)"),
            {"t": tid, "h": host},
        )
        await conn.execute(
            text(
                "INSERT INTO tenant_branding (tenant_id, short_name, primary_color,"
                " primary_foreground_color) VALUES (:t, :n, '#123456', '#ffffff')"
            ),
            {"t": tid, "n": slug},
        )
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled) VALUES"
                " (:t, 'students', true), (:t, 'fees', false)"
            ),
            {"t": tid},
        )
        for i, bid in enumerate(branch_ids):
            await conn.execute(
                text(
                    "INSERT INTO branches (tenant_id, id, name, is_main)"
                    " VALUES (:t, :id, :name, :main)"
                ),
                {"t": tid, "id": bid, "name": f"{slug} branch {i}", "main": i == 0},
            )
        await conn.execute(
            text(
                "INSERT INTO users (tenant_id, id, username, password_hash)"
                " VALUES (:t, :id, :u, :h)"
            ),
            {"t": tid, "id": user_id, "u": TEST_USERNAME, "h": _TEST_HASH},
        )
        await conn.execute(
            text(
                "INSERT INTO academic_sessions (tenant_id, name, starts_on, ends_on, is_current)"
                " VALUES (:t, '2026-27', '2026-04-01', '2027-03-31', true)"
            ),
            {"t": tid},
        )
        await seed_system_roles(conn)
        await grant_role(conn, user_id, "admin")  # `staff` is the school's admin
    return School(id=tid, slug=slug, host=host, branch_ids=branch_ids, user_id=user_id)


async def _drop_school(owner: AsyncEngine, school: School) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        for table in (
            "attendance_alerts",
            "attendance_settings",
            "push_subscriptions",
            "student_imports",
            "student_leave_requests",
            "fee_integrity_findings",
            "fee_integrity_runs",
            "payment_allocations",
            "payments",
            "fee_challan_previous",
            "fee_challan_items",
            "fee_challans",
            "student_fee_adjustments",
            "fee_settings",
            "fee_structures",
            "fee_heads",
            "staff_attendance",
            "student_attendance",
            "enrollments",
            "student_guardians",
            "students",
            "guardians",
            "families",
            "class_subjects",
            "sections",
            "staff",
            "classes",
            "subjects",
            "number_sequences",
            "user_roles",
            "role_permissions",
            "roles",
            "academic_sessions",
            "branches",
            "refresh_tokens",
            "password_reset_tokens",
            "users",
            "tenant_modules",
            "tenant_branding",
            "tenant_domains",
            "feature_flag_tenants",
            "subscriptions",
        ):
            await conn.execute(text(f"DELETE FROM {table}"))  # noqa: S608 (fixed names)
        await conn.execute(text("DELETE FROM tenants"))
        await conn.execute(text("DELETE FROM audit_log"))


@pytest.fixture
async def two_schools(owner_engine: AsyncEngine) -> AsyncIterator[tuple[School, School]]:
    a = await _create_school(owner_engine, "active")
    b = await _create_school(owner_engine, "active")
    yield a, b
    await _drop_school(owner_engine, a)
    await _drop_school(owner_engine, b)


@pytest.fixture
async def suspended_school(owner_engine: AsyncEngine) -> AsyncIterator[School]:
    s = await _create_school(owner_engine, "suspended")
    yield s
    await _drop_school(owner_engine, s)
