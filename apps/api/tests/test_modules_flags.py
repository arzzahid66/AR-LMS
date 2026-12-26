"""Module registry, per-school module guard and feature flags (RULES R5.1-R5.2, R9.3-R9.4)."""

import ast
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import APIRouter, Depends, FastAPI
from fastapi.routing import iter_route_contexts
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.flags import require_flag
from app.core.modules import Module, mount_modules
from app.core.parents import FLAG, require_child
from app.main import app, lifespan
from app.modules import REGISTRY
from tests.conftest import TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

# /api/v1 routes that belong to core and are not module-gated.
CORE_ROUTES = {"/api/v1/tenant", "/api/v1/permissions"}
CORE_PREFIXES = (
    "/api/v1/auth/",
    "/api/v1/branches",
    "/api/v1/academic-sessions",
    "/api/v1/roles",
    "/api/v1/users",
)  # core: never module-gated  # login and account endpoints: core, never module-gated
MODULES_DIR = Path(__file__).resolve().parents[1] / "app" / "modules"


def _api_routes(target: FastAPI) -> list[tuple[str, set[str], Any]]:
    """(path, methods, dependant) of every endpoint, including routes of included routers
    (FastAPI keeps those as lazily-resolved _IncludedRouter entries in app.routes)."""
    out = []
    for ctx in iter_route_contexts(target.routes):
        dependant = getattr(ctx, "dependant", None)
        if dependant is not None and ctx.path:
            out.append((ctx.path, set(ctx.methods or ()), dependant))
    return out


def _guard_keys(dependant: Any) -> set[str]:
    keys: set[str] = set()
    stack = list(dependant.dependencies)
    while stack:
        dep = stack.pop()
        key = getattr(dep.call, "module_key", None)
        if key:
            keys.add(key)
        stack.extend(dep.dependencies)
    return keys


# A portal is another view of modules' data, outside their own prefixes: each of its routes
# carries the guard of the module whose code serves it.
PORTALS = {"parent"}


def unguarded_routes(target: FastAPI) -> list[str]:
    """Every /api/v1 route outside core must carry the guard of the module it lives under."""
    bad = []
    for path, _, dependant in _api_routes(target):
        if not path.startswith("/api/v1/") or path in CORE_ROUTES:
            continue
        if path.startswith(CORE_PREFIXES):
            continue
        area = path.split("/")[3]
        if area in PORTALS:
            area = dependant.call.__module__.split(".")[2]  # app.modules.<key>.<file>
        if _guard_keys(dependant) != {area}:
            bad.append(path)
    return bad


def unguarded_parent_routes(target: FastAPI) -> list[str]:
    """Parent routes without the portal's flag, or naming a child without the core check."""
    bad = []
    for path, _, dependant in _api_routes(target):
        if not path.startswith("/api/v1/parent/"):
            continue
        calls, stack = [], list(dependant.dependencies)
        while stack:
            dep = stack.pop()
            calls.append(dep.call)
            stack.extend(dep.dependencies)
        flagged = any(getattr(c, "flag_key", None) == FLAG for c in calls)
        child = "{" in path  # any id in the path belongs to a child
        if not flagged or (child and require_child not in calls):
            bad.append(path)
    return bad


def test_every_parent_route_checks_the_flag_and_the_child() -> None:
    assert unguarded_parent_routes(app) == []


def test_checker_catches_a_parent_route_without_its_checks() -> None:
    rogue = APIRouter()

    @rogue.get("/children/{student_id}/no-child-check", dependencies=[Depends(require_flag(FLAG))])
    async def no_child_check() -> None: ...

    @rogue.get("/challans/{challan_id}", dependencies=[Depends(require_flag(FLAG))])
    async def no_child_in_path() -> None: ...

    @rogue.get("/children/{student_id}/no-flag", dependencies=[Depends(require_child)])
    async def no_flag() -> None: ...

    test_app = FastAPI()
    test_app.include_router(rogue, prefix="/api/v1/parent")
    assert len(unguarded_parent_routes(test_app)) == 3


# ---- registry ----


def test_every_module_route_is_guarded() -> None:
    assert unguarded_routes(app) == []


def test_checker_catches_a_module_mounted_without_guard() -> None:
    rogue = APIRouter()

    @rogue.get("")
    async def leak() -> dict[str, str]:
        return {}

    test_app = FastAPI()
    mount_modules(test_app, [REGISTRY[0]])
    test_app.include_router(rogue, prefix="/api/v1/rogue")  # bypasses the registry
    assert unguarded_routes(test_app) == ["/api/v1/rogue"]


def test_registry_mounts_every_module_once() -> None:
    keys = [m.key for m in REGISTRY]
    assert len(keys) == len(set(keys))
    routes = [(path, m) for path, methods, _ in _api_routes(app) for m in methods]
    assert len(routes) == len(set(routes)), "a route is mounted twice"
    paths = {p for p, _ in routes}
    for key in keys:
        assert any(p == f"/api/v1/{key}" or p.startswith(f"/api/v1/{key}/") for p in paths), key
    with pytest.raises(ValueError, match="registered twice"):
        mount_modules(FastAPI(), [REGISTRY[0], Module(REGISTRY[0].key, APIRouter())])


def test_modules_do_not_import_each_other() -> None:
    keys = {m.key for m in REGISTRY}
    bad = []
    for path in MODULES_DIR.glob("*/**/*.py"):
        own = path.relative_to(MODULES_DIR).parts[0]
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            names = []
            if isinstance(node, ast.ImportFrom) and node.module:
                names = [node.module] + [f"{node.module}.{a.name}" for a in node.names]
            elif isinstance(node, ast.Import):
                names = [a.name for a in node.names]
            for name in names:
                parts = name.split(".")
                if parts[:2] == ["app", "modules"] and len(parts) > 2:
                    if parts[2] in keys and parts[2] != own:
                        bad.append(f"{path.name} imports {name}")
    assert bad == []


# ---- module guard ----


async def _set_module(owner: AsyncEngine, school: School, key: str, enabled: bool) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled, limits)"
                " VALUES (:t, :k, :e, '{}'::jsonb)"
                " ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = EXCLUDED.enabled"
            ),
            {"t": school.id, "k": key, "e": enabled},
        )


async def test_module_off_is_403_and_data_is_kept(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    await _set_module(owner_engine, a, "fees", True)
    await _set_module(owner_engine, b, "fees", True)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE tenant_modules SET limits = '{\"cap\": 7}' WHERE module_key = 'fees'")
        )
    assert (await client.get("/api/v1/fees", headers=a.headers())).status_code == 200

    await _set_module(owner_engine, a, "fees", False)
    resp = await client.get("/api/v1/fees", headers=a.headers())
    assert resp.status_code == 403
    assert resp.json() == {"detail": "module not enabled"}
    # Other school unaffected; core endpoints are never module-gated.
    assert (await client.get("/api/v1/fees", headers=b.headers())).status_code == 200
    assert (await client.get("/api/v1/branches", headers=a.headers())).status_code == 200

    # Data is kept while off (the row, its limits, the school's branches).
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        limits = (
            await conn.execute(text("SELECT limits FROM tenant_modules WHERE module_key = 'fees'"))
        ).scalar_one()
        branches = (await conn.execute(text("SELECT count(*) FROM branches"))).scalar_one()
    assert limits == {"cap": 7}
    assert branches == len(a.branch_ids)

    await _set_module(owner_engine, a, "fees", True)  # no restart needed
    assert (await client.get("/api/v1/fees", headers=a.headers())).status_code == 200


async def test_module_without_row_is_403(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools  # test schools have rows only for students (on) and fees (off)
    assert (await client.get("/api/v1/students", headers=a.headers())).status_code == 200
    for key in ("fees", "attendance", "announcements"):
        resp = await client.get(f"/api/v1/{key}", headers=a.headers())
        assert resp.status_code == 403, key


async def test_module_guard_runs_after_tenant_resolution(
    client: httpx.AsyncClient, suspended_school: School
) -> None:
    assert (
        await client.get("/api/v1/students", headers={"Host": "nope.localhost"})
    ).status_code == 404
    resp = await client.get("/api/v1/students", headers={"Host": suspended_school.host})
    assert resp.status_code == 403
    assert resp.json() == {"detail": "school suspended"}


# ---- feature flags ----

SetStage = Callable[[str, tuple[School, ...]], Awaitable[None]]


@pytest.fixture
async def flag(owner_engine: AsyncEngine) -> AsyncIterator[tuple[str, SetStage]]:
    """A throwaway flag; set_stage(stage, pilot_schools) rewrites stage and pilot list."""
    key = f"test_flag_{uuid4().hex[:10]}"
    pilots: set[UUID] = set()

    async def set_stage(stage: str, pilot_schools: tuple[School, ...] = ()) -> None:
        async with owner_engine.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO feature_flags (key, stage) VALUES (:k, :s)"
                    " ON CONFLICT (key) DO UPDATE SET stage = EXCLUDED.stage"
                ),
                {"k": key, "s": stage},
            )
        for school in pilot_schools:
            pilots.add(school.id)
            async with owner_engine.begin() as conn:
                await set_context(conn, school.id, TEST_USER_ID)
                await conn.execute(
                    text(
                        "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                        " VALUES (:t, :k) ON CONFLICT DO NOTHING"
                    ),
                    {"t": school.id, "k": key},
                )

    yield key, set_stage
    for tid in pilots:
        async with owner_engine.begin() as conn:
            await set_context(conn, tid, TEST_USER_ID)
            await conn.execute(
                text("DELETE FROM feature_flag_tenants WHERE flag_key = :k"), {"k": key}
            )
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        await conn.execute(text("DELETE FROM feature_flags WHERE key = :k"), {"k": key})


async def _flags(client: httpx.AsyncClient, school: School) -> list[str]:
    resp = await client.get("/api/v1/tenant", headers={"Host": school.host})
    assert resp.status_code == 200
    flags: list[str] = resp.json()["feature_flags"]
    return flags


async def test_flag_stages_per_school_without_restart(
    client: httpx.AsyncClient,
    two_schools: tuple[School, School],
    flag: tuple[str, SetStage],
) -> None:
    a, b = two_schools
    key, set_stage = flag
    expected = {
        "off": (False, False),
        "pilot": (True, False),  # only the listed school
        "general": (True, True),
        "retired": (True, True),  # permanent: on for everyone
    }
    for stage in ("off", "pilot", "general", "retired", "off"):
        await set_stage(stage, (a,) if stage == "pilot" else ())
        got = (key in await _flags(client, a), key in await _flags(client, b))
        assert got == expected[stage], stage


async def test_require_flag_dependency(
    two_schools: tuple[School, School], flag: tuple[str, SetStage]
) -> None:
    a, b = two_schools
    key, set_stage = flag
    test_app = FastAPI(lifespan=lifespan)
    router = APIRouter()

    @router.get("/flagged", dependencies=[Depends(require_flag(key))])
    async def flagged() -> dict[str, str]:
        return {"ok": "yes"}

    test_app.include_router(router)
    await set_stage("pilot", (a,))
    async with test_app.router.lifespan_context(test_app):
        transport = httpx.ASGITransport(app=test_app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            assert (await c.get("/flagged", headers=a.headers())).status_code == 200
            resp = await c.get("/flagged", headers=b.headers())
            assert resp.status_code == 403
            assert resp.json() == {"detail": "feature not enabled"}


async def test_app_cannot_read_flag_tables(
    app_engine: AsyncEngine, two_schools: tuple[School, School], flag: tuple[str, SetStage]
) -> None:
    a, b = two_schools
    key, set_stage = flag
    await set_stage("pilot", (a,))
    for sql in ("SELECT * FROM feature_flags", "SELECT * FROM feature_flag_tenants"):
        with pytest.raises(DBAPIError, match="permission denied"):
            async with app_engine.begin() as conn:
                await set_context(conn, a.id)
                await conn.execute(text(sql))
    # The function reveals only this school's keys: B never learns A is a pilot.
    for tid, expected in ((a.id, True), (b.id, False), (None, False)):
        async with app_engine.begin() as conn:
            await set_context(conn, tid)
            keys = set((await conn.execute(text("SELECT enabled_feature_flags()"))).scalars())
        assert (key in keys) is expected, tid
