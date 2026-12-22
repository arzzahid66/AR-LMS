"""QA: /health/db fails closed with a generic 503 (no host, user or driver text). No DB needed."""

from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from sqlalchemy.exc import OperationalError

from app.core.db import get_session
from app.main import app

pytestmark = pytest.mark.anyio

ERRORS = [
    OperationalError("SELECT 1", {}, Exception("fss_app@pgbouncer:6432 password=secret")),
    ConnectionRefusedError("fss_app@pgbouncer:6432 refused"),
]


@pytest.mark.parametrize("error", ERRORS, ids=["sqlalchemy", "oserror"])
async def test_health_db_unavailable_is_generic(
    client: httpx.AsyncClient, error: Exception
) -> None:
    class BrokenSession:
        async def execute(self, *_args: Any, **_kwargs: Any) -> None:
            raise error

    async def broken_session() -> AsyncIterator[BrokenSession]:
        yield BrokenSession()

    app.dependency_overrides[get_session] = broken_session
    try:
        resp = await client.get("/health/db")
    finally:
        app.dependency_overrides.clear()
    assert resp.status_code == 503
    assert resp.json() == {"detail": "database unavailable"}
    for leak in ("fss_app", "pgbouncer", "6432", "secret"):
        assert leak not in resp.text


async def test_health_db_times_out_fast(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """QA Q1: Postgres down behind a live PgBouncer must not hang the health check."""
    import asyncio

    from app import health

    class HangingSession:
        async def execute(self, *_args: Any, **_kwargs: Any) -> None:
            await asyncio.sleep(10)

    async def hanging_session() -> AsyncIterator[HangingSession]:
        yield HangingSession()

    monkeypatch.setattr(health, "DB_CHECK_TIMEOUT_SECONDS", 0.05)
    app.dependency_overrides[get_session] = hanging_session
    try:
        resp = await client.get("/health/db")
    finally:
        app.dependency_overrides.clear()
    assert resp.status_code == 503
    assert resp.json() == {"detail": "database unavailable"}
