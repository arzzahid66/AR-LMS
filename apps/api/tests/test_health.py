"""Health endpoints. The DB tests need a running Postgres (see the handoff: `make dev`)."""

import httpx
import pytest
from sqlalchemy import text

from app.core.db import get_sessionmaker

pytestmark = pytest.mark.anyio


async def test_health(client: httpx.AsyncClient) -> None:
    resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


async def test_health_db(client: httpx.AsyncClient) -> None:
    resp = await client.get("/health/db")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


async def test_app_role_is_not_privileged() -> None:
    """RULES R1.4: the runtime role is not superuser, has no BYPASSRLS, and owns no database."""
    async with get_sessionmaker()() as session:
        row = (
            await session.execute(
                text(
                    "SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,"
                    " EXISTS (SELECT 1 FROM pg_database d WHERE d.datdba = r.oid) AS owns_db"
                    " FROM pg_roles r WHERE r.rolname = current_user"
                )
            )
        ).one()
    assert row.rolsuper is False
    assert row.rolbypassrls is False
    assert row.rolcreaterole is False
    assert row.rolcreatedb is False
    assert row.owns_db is False
