"""Health endpoints. The DB tests need a running Postgres (see the handoff: `make dev`)."""

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

pytestmark = pytest.mark.anyio


async def test_health(client: httpx.AsyncClient) -> None:
    resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


async def test_health_db(client: httpx.AsyncClient) -> None:
    resp = await client.get("/health/db")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


async def test_app_role_is_not_privileged(app_engine: AsyncEngine) -> None:
    """RULES R1.4: the runtime role is not superuser, has no BYPASSRLS, and owns nothing
    (an owner silently bypasses RLS that is not FORCEd)."""
    async with app_engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,"
                    " EXISTS (SELECT 1 FROM pg_database d WHERE d.datdba = r.oid) AS owns_db,"
                    " EXISTS (SELECT 1 FROM pg_class c WHERE c.relowner = r.oid) AS owns_rel,"
                    " EXISTS (SELECT 1 FROM pg_proc p WHERE p.proowner = r.oid) AS owns_fn,"
                    " EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspowner = r.oid)"
                    "   AS owns_schema"
                    " FROM pg_roles r WHERE r.rolname = current_user"
                )
            )
        ).one()
    assert row.rolsuper is False
    assert row.rolbypassrls is False
    assert row.rolcreaterole is False
    assert row.rolcreatedb is False
    assert row.owns_db is False
    assert row.owns_rel is False
    assert row.owns_fn is False
    assert row.owns_schema is False
