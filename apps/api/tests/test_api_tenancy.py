"""Tenant resolution and isolation through the HTTP API."""

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import get_settings
from tests.conftest import TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio


@pytest.fixture
def dev_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "dev_mode", True)


@pytest.fixture
def prod_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "dev_mode", False)


async def test_tenant_context_by_host(
    client: httpx.AsyncClient, two_schools: tuple[School, School], prod_mode: None
) -> None:
    a, _ = two_schools
    resp = await client.get("/api/v1/tenant", headers={"Host": f"{a.host.upper()}:8000"})
    assert resp.status_code == 200
    # Pre-login shape (T6): branding + enabled module keys; no status, limits or ids.
    # Only enabled modules ('fees' is off for test schools).
    body = resp.json()
    flags = body.pop("feature_flags")
    assert isinstance(flags, list) and "dashboard_v2" not in flags  # al-noor's pilot only
    assert body == {
        "name": f"School {a.slug}",
        "short_name": a.slug,
        "logo_url": None,
        "primary_color": "#123456",
        "primary_foreground_color": "#ffffff",
        "show_powered_by": True,
        "modules": ["students"],
    }


async def test_branches_are_isolated(
    client: httpx.AsyncClient, two_schools: tuple[School, School], prod_mode: None
) -> None:
    a, b = two_schools
    for school in (a, b):
        resp = await client.get("/api/v1/branches", headers={"Host": school.host})
        assert resp.status_code == 200
        rows = resp.json()
        assert {r["id"] for r in rows} == {str(i) for i in school.branch_ids}
        assert {r["tenant_id"] for r in rows} == {str(school.id)}


async def test_unknown_host_is_404(client: httpx.AsyncClient, prod_mode: None) -> None:
    for host in ("nope.localhost", "127.0.0.1:8000", ""):
        resp = await client.get("/api/v1/branches", headers={"Host": host})
        assert resp.status_code == 404, host
        assert resp.json() == {"detail": "school not found"}


async def test_suspended_school_is_403(
    client: httpx.AsyncClient, suspended_school: School, prod_mode: None
) -> None:
    for path in ("/api/v1/tenant", "/api/v1/branches"):
        resp = await client.get(path, headers={"Host": suspended_school.host})
        assert resp.status_code == 403
        assert resp.json() == {"detail": "school suspended"}


async def test_x_tenant_ignored_unless_dev_mode(
    client: httpx.AsyncClient, two_schools: tuple[School, School], prod_mode: None
) -> None:
    a, b = two_schools
    resp = await client.get("/api/v1/tenant", headers={"Host": a.host, "X-Tenant": b.slug})
    assert resp.json()["name"] == f"School {a.slug}"


async def test_x_tenant_in_dev_mode(
    client: httpx.AsyncClient, two_schools: tuple[School, School], dev_mode: None
) -> None:
    _, b = two_schools
    resp = await client.get("/api/v1/tenant", headers={"Host": "127.0.0.1", "X-Tenant": b.slug})
    assert resp.json()["name"] == f"School {b.slug}"


async def test_create_branch_needs_user(
    client: httpx.AsyncClient, two_schools: tuple[School, School], prod_mode: None
) -> None:
    a, _ = two_schools
    resp = await client.post("/api/v1/branches", headers={"Host": a.host}, json={"name": "X"})
    assert resp.status_code == 401


async def test_create_branch_is_scoped_and_audited(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    dev_mode: None,
) -> None:
    a, b = two_schools
    resp = await client.post(
        "/api/v1/branches",
        headers={"Host": a.host},
        # tenant_id in the body is not part of the schema and is ignored
        json={"name": "New Campus", "address": "Street 1", "tenant_id": str(b.id)},
    )
    assert resp.status_code == 201
    created = resp.json()
    assert created["tenant_id"] == str(a.id)

    a_ids = {
        r["id"] for r in (await client.get("/api/v1/branches", headers={"Host": a.host})).json()
    }
    b_ids = {
        r["id"] for r in (await client.get("/api/v1/branches", headers={"Host": b.host})).json()
    }
    assert created["id"] in a_ids
    assert created["id"] not in b_ids

    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        log = (
            await conn.execute(
                text(
                    "SELECT action, actor_user_id, ip FROM audit_log"
                    " WHERE table_name = 'branches' AND row_id = :id"
                ),
                {"id": created["id"]},
            )
        ).one()
    assert log.action == "INSERT"
    assert log.actor_user_id == get_settings().dev_user_id
    assert log.ip is not None


async def test_create_branch_validates(
    client: httpx.AsyncClient, two_schools: tuple[School, School], dev_mode: None
) -> None:
    a, _ = two_schools
    resp = await client.post("/api/v1/branches", headers={"Host": a.host}, json={"name": ""})
    assert resp.status_code == 422


async def test_tenant_lists_only_registered_modules(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """QA Q1: an enabled tenant_modules row with no module in the code is not announced."""
    a, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'transport', true)"
            ),
            {"t": a.id},
        )
    resp = await client.get("/api/v1/tenant", headers={"Host": a.host})
    assert resp.json()["modules"] == ["students"]
    assert (await client.get("/api/v1/transport", headers={"Host": a.host})).status_code == 404
