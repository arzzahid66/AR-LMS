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
from app.main import app

TEST_USER_ID = UUID("00000000-0000-7000-8000-0000000007e5")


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


async def _create_school(owner: AsyncEngine, status: str) -> School:
    tid = uuid4()
    slug = f"test-{tid.hex[:12]}"
    host = f"{slug}.localhost"
    branch_ids = (uuid4(), uuid4())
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
    return School(id=tid, slug=slug, host=host, branch_ids=branch_ids)


async def _drop_school(owner: AsyncEngine, school: School) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        for table in (
            "branches",
            "tenant_modules",
            "tenant_branding",
            "tenant_domains",
            "feature_flag_tenants",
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
