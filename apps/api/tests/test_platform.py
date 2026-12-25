"""M1 slice 3: the Super Admin platform service (separate app, role, secret, audit)."""

import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import httpx
import jwt
import pytest
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import get_settings
from app.core.db import create_engine
from app.core.passwords import hash_password
from app.core.tokens import create_access_token as create_school_token
from app.main import app as school_app
from app.platform.config import PlatformSettings, get_platform_settings
from app.platform.security import current_step, new_totp_secret, totp_code
from app.platform_main import app as platform_app
from tests.conftest import (
    TEST_PASSWORD,
    TEST_USER_ID,
    TEST_USERNAME,
    School,
    _drop_school,
    set_context,
)

pytestmark = pytest.mark.anyio

SUPER_PASSWORD = "super-admin-pass-2026"  # noqa: S105 (test value)
_SUPER_HASH = hash_password(SUPER_PASSWORD)
P = "/platform/v1"


@dataclass
class Admin:
    id: UUID
    email: str
    secret: str
    last_step: int = 0
    created_tenants: list[UUID] = field(default_factory=list)

    def code(self) -> str:
        """A valid, unused code (each code works once, so move one step forward each call)."""
        self.last_step = max(current_step(), self.last_step + 1)
        return totp_code(self.secret, self.last_step)


@pytest.fixture
async def platform() -> AsyncIterator[httpx.AsyncClient]:
    async with platform_app.router.lifespan_context(platform_app):
        transport = httpx.ASGITransport(app=platform_app)
        async with httpx.AsyncClient(transport=transport, base_url="http://platform") as c:
            yield c


@pytest.fixture
async def school_api() -> AsyncIterator[httpx.AsyncClient]:
    async with school_app.router.lifespan_context(school_app):
        transport = httpx.ASGITransport(app=school_app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            yield c


@pytest.fixture
async def platform_engine() -> AsyncIterator[AsyncEngine]:
    engine = create_engine(get_platform_settings().platform_database_url.get_secret_value())
    yield engine
    await engine.dispose()


@pytest.fixture
async def admin(owner_engine: AsyncEngine) -> AsyncIterator[Admin]:
    a = Admin(
        id=uuid4(), email=f"super-{uuid4().hex[:10]}@test.localhost", secret=new_totp_secret()
    )
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO super_admins (id, email, password_hash, totp_secret)"
                " VALUES (:id, :e, :h, :t)"
            ),
            {"id": a.id, "e": a.email, "h": _SUPER_HASH, "t": a.secret},
        )
    yield a
    for tid in a.created_tenants:
        await _drop_school(owner_engine, School(tid, "x", "x", (), uuid4()))
    async with owner_engine.begin() as conn:
        await conn.execute(text("DELETE FROM platform_audit_log WHERE actor_id = :a"), {"a": a.id})
        await conn.execute(text("DELETE FROM super_admins WHERE id = :a"), {"a": a.id})
    # Best effort: test plans/flags (a plan still used by a fixture school stays until it is gone).
    for sql in (
        "DELETE FROM plans WHERE key LIKE 'test-%'",
        "DELETE FROM feature_flag_tenants WHERE flag_key LIKE 'test_%'",
        "DELETE FROM feature_flags WHERE key LIKE 'test_%'",
    ):
        try:
            async with owner_engine.begin() as conn:
                await set_context(conn, None, TEST_USER_ID)
                await conn.execute(text(sql))
        except DBAPIError:
            pass


async def sign_in(client: httpx.AsyncClient, admin: Admin) -> dict[str, str]:
    r = await client.post(
        f"{P}/auth/login", json={"email": admin.email, "password": SUPER_PASSWORD}
    )
    assert r.status_code == 200, r.text
    body = {"challenge_token": r.json()["challenge_token"], "code": admin.code()}
    r = await client.post(f"{P}/auth/totp", json=body)
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


async def create_school(
    client: httpx.AsyncClient, admin: Admin, headers: dict[str, str], **extra: Any
) -> dict[str, Any]:
    slug = f"t-{uuid4().hex[:10]}"
    r = await client.post(
        f"{P}/schools",
        headers=headers,
        json={"slug": slug, "name": f"School {slug}", "host": f"{slug}.localhost", **extra},
    )
    assert r.status_code == 201, r.text
    body: dict[str, Any] = r.json()
    admin.created_tenants.append(UUID(body["school"]["id"]))
    return body


async def audit_actions(owner: AsyncEngine, admin: Admin) -> list[str]:
    async with owner.connect() as conn:
        rows = await conn.execute(
            text("SELECT action FROM platform_audit_log WHERE actor_id = :a ORDER BY at, id"),
            {"a": admin.id},
        )
        return [r[0] for r in rows]


async def put_stage(
    client: httpx.AsyncClient, headers: dict[str, str], key: str, stage: str
) -> httpx.Response:
    return await client.put(f"{P}/flags/{key}/stage", headers=headers, json={"stage": stage})


# ---- separation ----


async def test_tokens_do_not_cross_between_platform_and_school(
    platform: httpx.AsyncClient,
    school_api: httpx.AsyncClient,
    admin: Admin,
    two_schools: tuple[School, School],
) -> None:
    a, _ = two_schools
    headers = await sign_in(platform, admin)
    # A platform token on the school API: wrong secret, no tid claim.
    r = await school_api.get("/api/v1/branches", headers={"Host": a.host, **headers})
    assert r.status_code == 401
    # A school token on the platform API.
    assert (await platform.get(f"{P}/schools", headers=a.headers())).status_code == 401
    # A token signed with the school secret, even with the platform audience, is refused.
    forged = jwt.encode(
        {
            "sub": str(admin.id),
            "aud": "fss-platform",
            "jti": "x",
            "iat": int(time.time()),
            "exp": int(time.time()) + 600,
            "ver": 0,
        },
        get_settings().jwt_secret.get_secret_value(),
        algorithm="HS256",
    )
    r = await platform.get(f"{P}/schools", headers={"Authorization": f"Bearer {forged}"})
    assert r.status_code == 401
    # A school token minted for the same user id is refused as well.
    token, _ = create_school_token(admin.id, a.id, 0)
    r = await platform.get(f"{P}/schools", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 401
    assert (await platform.get(f"{P}/schools")).status_code == 401


async def test_school_host_cannot_reach_platform_routes(
    school_api: httpx.AsyncClient, platform: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    for path in (f"{P}/schools", f"{P}/auth/login", f"{P}/flags", f"{P}/audit"):
        assert (await school_api.get(path, headers=a.headers())).status_code == 404, path
        assert (await school_api.post(path, headers=a.headers(), json={})).status_code == 404
    # ... and the platform app serves no school routes.
    assert (await platform.get("/api/v1/branches", headers=a.headers())).status_code == 404
    school_paths = {getattr(r, "path", "") for r in school_app.routes}
    assert not any(p.startswith("/platform") for p in school_paths)


def test_platform_secret_must_differ_from_school_secret() -> None:
    school = get_settings().jwt_secret.get_secret_value()
    url = SecretStr("postgresql+asyncpg://u:p@h/db")
    same = PlatformSettings(platform_database_url=url, platform_jwt_secret=SecretStr(school))
    with pytest.raises(RuntimeError, match="must differ"):
        same.check_safe_to_start()
    # The env var alone is enough (the school settings may not load in a platform container).
    import os  # noqa: PLC0415

    old = os.environ.get("JWT_SECRET")
    os.environ["JWT_SECRET"] = "e" * 40
    try:
        env_same = PlatformSettings(
            platform_database_url=url, platform_jwt_secret=SecretStr("e" * 40)
        )
        with pytest.raises(RuntimeError, match="must differ"):
            env_same.check_safe_to_start()
        # And the school API refuses to start when PLATFORM_JWT_SECRET is the same.
        os.environ["PLATFORM_JWT_SECRET"] = get_settings().jwt_secret.get_secret_value()
        with pytest.raises(RuntimeError, match="must differ"):
            get_settings().check_safe_to_start()
    finally:
        os.environ.pop("PLATFORM_JWT_SECRET", None)
        if old is None:
            os.environ.pop("JWT_SECRET", None)
        else:
            os.environ["JWT_SECRET"] = old
    short = PlatformSettings(platform_database_url=url, platform_jwt_secret=SecretStr("short"))
    with pytest.raises(RuntimeError, match="at least"):
        short.check_safe_to_start()


# ---- 2FA ----


async def test_two_factor_is_required(platform: httpx.AsyncClient, admin: Admin) -> None:
    r = await platform.post(
        f"{P}/auth/login", json={"email": admin.email, "password": SUPER_PASSWORD}
    )
    assert r.status_code == 200
    assert set(r.json()) == {"challenge_token", "expires_in", "next"}  # no access token yet
    challenge = r.json()["challenge_token"]
    # The challenge is not an access token.
    r = await platform.get(f"{P}/schools", headers={"Authorization": f"Bearer {challenge}"})
    assert r.status_code == 401
    # Wrong code, missing code.
    r = await platform.post(f"{P}/auth/totp", json={"challenge_token": challenge, "code": "000000"})
    assert r.status_code == 401
    r = await platform.post(f"{P}/auth/totp", json={"challenge_token": challenge})
    assert r.status_code == 422
    # A right code works once.
    body = {"challenge_token": challenge, "code": admin.code()}
    ok = await platform.post(f"{P}/auth/totp", json=body)
    assert ok.status_code == 200
    assert (await platform.post(f"{P}/auth/totp", json=body)).status_code == 401  # replay
    token = {"Authorization": f"Bearer {ok.json()['access_token']}"}
    assert (await platform.get(f"{P}/auth/me", headers=token)).json()["email"] == admin.email
    # Wrong password and unknown email look the same.
    bad = await platform.post(
        f"{P}/auth/login", json={"email": admin.email, "password": "nope-nope-nope"}
    )
    unknown = await platform.post(
        f"{P}/auth/login", json={"email": "x@y.zz", "password": "nope-nope-nope"}
    )
    assert (bad.status_code, bad.json()) == (401, {"detail": "invalid credentials"})
    assert (unknown.status_code, unknown.json()) == (401, {"detail": "invalid credentials"})


async def test_lockout_after_repeated_failures(platform: httpx.AsyncClient, admin: Admin) -> None:
    for _ in range(5):
        r = await platform.post(
            f"{P}/auth/login", json={"email": admin.email, "password": "wrong-wrong-wrong"}
        )
        assert r.status_code == 401
    r = await platform.post(
        f"{P}/auth/login", json={"email": admin.email, "password": SUPER_PASSWORD}
    )
    assert r.status_code == 429


async def test_logout_ends_sessions(platform: httpx.AsyncClient, admin: Admin) -> None:
    headers = await sign_in(platform, admin)
    assert (await platform.post(f"{P}/auth/logout", headers=headers)).status_code == 204
    assert (await platform.get(f"{P}/schools", headers=headers)).status_code == 401


# ---- onboarding ----


async def test_onboarding_creates_a_working_school(
    platform: httpx.AsyncClient,
    school_api: httpx.AsyncClient,
    admin: Admin,
    owner_engine: AsyncEngine,
) -> None:
    headers = await sign_in(platform, admin)
    plan = await platform.post(
        f"{P}/plans",
        headers=headers,
        json={
            "key": f"test-{uuid4().hex[:8]}",
            "name": "Basic",
            "modules": {"students": {"cap": 1}},
        },
    )
    assert plan.status_code == 201, plan.text
    created = await create_school(
        platform, admin, headers, plan_id=plan.json()["id"], admin_username="head"
    )
    temp = created["temporary_password"]
    school = created["school"]
    host = school["primary_host"]
    assert created["admin_username"] == "head"
    assert school["status"] == "trial"
    assert (school["branches_count"], school["users_count"]) == (1, 1)
    assert school["subscription"]["plan_key"] == plan.json()["key"]
    assert [(m["module_key"], m["enabled"]) for m in school["modules"]] == [("students", True)]
    again = await platform.get(f"{P}/schools/{school['id']}", headers=headers)
    assert temp not in again.text  # shown once

    # The first admin logs in on the school API and must change the password first.
    login = await school_api.post(
        "/api/v1/auth/login", headers={"Host": host}, json={"username": "head", "password": temp}
    )
    assert login.status_code == 200 and login.json()["must_change_password"] is True
    bearer = {"Host": host, "Authorization": f"Bearer {login.json()['access_token']}"}
    assert (await school_api.get("/api/v1/branches", headers=bearer)).status_code == 403
    changed = await school_api.post(
        "/api/v1/auth/change-password",
        headers=bearer,
        json={"current_password": temp, "new_password": "my-new-school-pass-9"},
    )
    assert changed.status_code == 200
    bearer = {"Host": host, "Authorization": f"Bearer {changed.json()['access_token']}"}
    branches = await school_api.get("/api/v1/branches", headers=bearer)
    assert [(b["name"], b["is_main"]) for b in branches.json()] == [("Main Campus", True)]
    sessions = await school_api.get("/api/v1/academic-sessions", headers=bearer)
    assert [s["is_current"] for s in sessions.json()] == [True]
    me = await school_api.get("/api/v1/auth/me", headers=bearer)
    assert "users.manage" in me.json()["permissions"]
    tenant = await school_api.get("/api/v1/tenant", headers={"Host": host})
    assert tenant.json()["modules"] == ["students"]  # the plan's module, nothing else

    # The temporary password is in no audit row.
    async with owner_engine.connect() as conn:
        dump = (
            await conn.execute(
                text(
                    "SELECT string_agg(coalesce(after::text, ''), ' ') FROM platform_audit_log"
                    " WHERE actor_id = :a"
                ),
                {"a": admin.id},
            )
        ).scalar_one()
    assert temp not in dump and "password" not in dump.lower()


async def test_onboarding_validation_and_uniqueness(
    platform: httpx.AsyncClient, admin: Admin, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    headers = await sign_in(platform, admin)
    base = {"name": "N", "slug": f"v-{uuid4().hex[:8]}"}
    for bad in (
        {"slug": "Bad Slug"},
        {"slug": "-x"},
        {"host": "https://evil.example"},
        {"host": "a b.localhost"},
        {"host": "x.localhost:8000"},
        {"primary_color": "blue"},
        {"admin_username": "has space"},
    ):
        r = await platform.post(f"{P}/schools", headers=headers, json={**base, **bad})
        assert r.status_code == 422, bad
    dup_slug = await platform.post(f"{P}/schools", headers=headers, json={**base, "slug": a.slug})
    assert dup_slug.status_code == 409
    dup_host = await platform.post(f"{P}/schools", headers=headers, json={**base, "host": a.host})
    assert dup_host.status_code == 409
    # Nothing was left half-created by the failed attempts.
    listed = await platform.get(f"{P}/schools", headers=headers, params={"q": base["slug"]})
    assert listed.json()["total"] == 0


async def test_list_search_filter_and_detail(
    platform: httpx.AsyncClient, admin: Admin, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    headers = await sign_in(platform, admin)
    r = await platform.get(f"{P}/schools", headers=headers, params={"q": a.slug})
    assert [s["id"] for s in r.json()["items"]] == [str(a.id)]
    item = r.json()["items"][0]
    assert (item["branches_count"], item["users_count"]) == (2, 1)
    r = await platform.get(f"{P}/schools", headers=headers, params={"q": "%"})
    assert r.json()["total"] == 0  # wildcard characters are literal
    one = {"q": b.slug, "status": "suspended"}
    assert (await platform.get(f"{P}/schools", headers=headers, params=one)).json()["total"] == 0
    two = {"q": b.slug, "status": "active"}
    assert (await platform.get(f"{P}/schools", headers=headers, params=two)).json()["total"] == 1
    bogus = await platform.get(f"{P}/schools", headers=headers, params={"status": "bogus"})
    assert bogus.status_code == 422
    assert (await platform.get(f"{P}/schools/{uuid4()}", headers=headers)).status_code == 404


async def test_branding_update_and_logo_rules(
    platform: httpx.AsyncClient, school_api: httpx.AsyncClient, admin: Admin
) -> None:
    headers = await sign_in(platform, admin)
    school = (await create_school(platform, admin, headers))["school"]
    url = f"{P}/schools/{school['id']}/branding"
    for bad in (
        "https://evil.example/x.png",
        "//evil.example/x.png",
        "/\\evil.example/x.png",
        "javascript:alert(1)",
        "logo.png",
    ):
        r = await platform.patch(url, headers=headers, json={"logo_url": bad})
        assert r.status_code == 422, bad
    r = await platform.patch(
        url,
        headers=headers,
        json={"name": "New Name", "logo_url": "/logos/x.svg", "primary_color": "#112233"},
    )
    assert r.status_code == 200, r.text
    assert (r.json()["name"], r.json()["branding"]["logo_url"]) == ("New Name", "/logos/x.svg")
    shell = await school_api.get("/api/v1/tenant", headers={"Host": school["primary_host"]})
    assert (shell.json()["name"], shell.json()["primary_color"]) == ("New Name", "#112233")
    r = await platform.patch(url, headers=headers, json={"clear_logo": True})
    assert r.json()["branding"]["logo_url"] is None


# ---- plans, modules, flags ----


async def test_plans_assign_and_module_override(
    platform: httpx.AsyncClient, school_api: httpx.AsyncClient, admin: Admin
) -> None:
    headers = await sign_in(platform, admin)
    key = f"test-{uuid4().hex[:8]}"
    unknown = {"key": key, "name": "x", "modules": {"nope": {}}}
    assert (await platform.post(f"{P}/plans", headers=headers, json=unknown)).status_code == 422
    first = {"key": key, "name": "P1", "modules": {"students": {}, "fees": {}}}
    p1 = (await platform.post(f"{P}/plans", headers=headers, json=first)).json()
    dup = await platform.post(f"{P}/plans", headers=headers, json={"key": key, "name": "dup"})
    assert dup.status_code == 409
    second = {"key": key + "b", "name": "P2", "modules": {"students": {"cap": 5}}}
    p2 = (await platform.post(f"{P}/plans", headers=headers, json=second)).json()
    school = (await create_school(platform, admin, headers))["school"]
    sid = school["id"]
    host = {"Host": school["primary_host"]}
    mods = await platform.put(
        f"{P}/schools/{sid}/plan", headers=headers, json={"plan_id": p1["id"]}
    )
    assert {m["module_key"]: m["enabled"] for m in mods.json()} == {"students": True, "fees": True}
    # Moving to a plan without `fees` turns it off; students gets the new limit.
    mods = await platform.put(
        f"{P}/schools/{sid}/plan", headers=headers, json={"plan_id": p2["id"]}
    )
    state = {m["module_key"]: (m["enabled"], m["limits"]) for m in mods.json()}
    assert state == {"students": (True, {"cap": 5}), "fees": (False, {})}
    detail = (await platform.get(f"{P}/schools/{sid}", headers=headers)).json()
    assert detail["subscription"]["plan_key"] == p2["key"]
    # Override on top of the plan.
    r = await platform.put(
        f"{P}/schools/{sid}/modules/attendance",
        headers=headers,
        json={"enabled": True, "limits": {"x": 1}},
    )
    assert r.status_code == 200
    tenant = await school_api.get("/api/v1/tenant", headers=host)
    assert tenant.json()["modules"] == ["attendance", "students"]
    nope = await platform.put(
        f"{P}/schools/{sid}/modules/nope", headers=headers, json={"enabled": True}
    )
    assert nope.status_code == 422
    # A plan in use cannot be deleted; an unused one can.
    assert (await platform.delete(f"{P}/plans/{p2['id']}", headers=headers)).status_code == 409
    spare = {"key": key + "c", "name": "P3"}
    p3 = (await platform.post(f"{P}/plans", headers=headers, json=spare)).json()
    assert (await platform.delete(f"{P}/plans/{p3['id']}", headers=headers)).status_code == 204
    upd = await platform.patch(f"{P}/plans/{p2['id']}", headers=headers, json={"is_active": False})
    assert upd.json()["is_active"] is False
    again = await platform.put(
        f"{P}/schools/{sid}/plan", headers=headers, json={"plan_id": p2["id"]}
    )
    assert again.status_code == 409


async def test_pilot_flag_is_visible_only_to_the_pilot_school(
    platform: httpx.AsyncClient,
    school_api: httpx.AsyncClient,
    admin: Admin,
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    headers = await sign_in(platform, admin)
    key = f"test_{uuid4().hex[:8]}"
    created = await platform.post(f"{P}/flags", headers=headers, json={"key": key})
    assert (created.status_code, created.json()["stage"]) == (201, "off")

    async def flags(school: School) -> list[str]:
        r = await school_api.get("/api/v1/tenant", headers={"Host": school.host})
        return list(r.json()["feature_flags"])

    assert key not in await flags(a)
    await put_stage(platform, headers, key, "pilot")
    assert key not in await flags(a)  # pilot with no pilot schools = nobody
    r = await platform.put(f"{P}/flags/{key}/pilots/{a.id}", headers=headers)
    assert [p["id"] for p in r.json()["pilot_schools"]] == [str(a.id)]
    assert key in await flags(a)
    assert key not in await flags(b)
    await put_stage(platform, headers, key, "off")
    assert key not in await flags(a)  # instant off
    await put_stage(platform, headers, key, "general")
    assert key in await flags(a) and key in await flags(b)
    await put_stage(platform, headers, key, "pilot")
    await platform.delete(f"{P}/flags/{key}/pilots/{a.id}", headers=headers)
    assert key not in await flags(a)
    assert (await put_stage(platform, headers, key, "bogus")).status_code == 422
    assert (
        await platform.post(f"{P}/flags", headers=headers, json={"key": key})
    ).status_code == 409
    missing = await platform.put(f"{P}/flags/nope_flag/pilots/{a.id}", headers=headers)
    assert missing.status_code == 404
    listed = (await platform.get(f"{P}/flags", headers=headers)).json()
    assert [f["stage"] for f in listed if f["key"] == key] == ["pilot"]


# ---- suspend ----


async def test_suspend_blocks_login_refresh_and_existing_tokens(
    platform: httpx.AsyncClient,
    school_api: httpx.AsyncClient,
    admin: Admin,
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    pheaders = await sign_in(platform, admin)
    creds = {"username": TEST_USERNAME, "password": TEST_PASSWORD}
    host = {"Host": a.host}
    login = await school_api.post("/api/v1/auth/login", headers=host, json=creds)
    assert login.status_code == 200
    access = {**host, "Authorization": f"Bearer {login.json()['access_token']}"}
    refresh = {"refresh_token": login.json()["refresh_token"]}
    assert (await school_api.get("/api/v1/branches", headers=access)).status_code == 200

    url = f"{P}/schools/{a.id}"
    assert (await platform.post(f"{url}/suspend", headers=pheaders, json={})).status_code == 422
    r = await platform.post(f"{url}/suspend", headers=pheaders, json={"reason": "unpaid fees"})
    assert r.status_code == 200 and r.json()["status"] == "suspended"
    again = await platform.post(f"{url}/suspend", headers=pheaders, json={"reason": "again"})
    assert again.status_code == 409

    assert (
        await school_api.post("/api/v1/auth/login", headers=host, json=creds)
    ).status_code == 403
    refreshed = await school_api.post("/api/v1/auth/refresh", headers=host, json=refresh)
    assert refreshed.status_code == 403
    assert (await school_api.get("/api/v1/branches", headers=access)).status_code == 403
    # Another school is untouched, and the data is kept.
    assert (await school_api.get("/api/v1/branches", headers=b.headers())).status_code == 200
    assert (await platform.get(url, headers=pheaders)).json()["branches_count"] == 2

    r = await platform.post(f"{url}/reactivate", headers=pheaders, json={"reason": "paid"})
    assert r.json()["status"] == "active"
    assert (
        await school_api.post("/api/v1/auth/login", headers=host, json=creds)
    ).status_code == 200
    twice = await platform.post(f"{url}/reactivate", headers=pheaders, json={"reason": "again"})
    assert twice.status_code == 409


# ---- audit ----


async def test_every_write_is_audited_and_reads_are_not(
    platform: httpx.AsyncClient,
    admin: Admin,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, _ = two_schools
    headers = await sign_in(platform, admin)
    url = f"{P}/schools/{a.id}"
    key = f"test-{uuid4().hex[:8]}"
    plan_body = {"key": key, "name": "P", "modules": {"students": {}}}
    plan = (await platform.post(f"{P}/plans", headers=headers, json=plan_body)).json()
    await platform.patch(f"{P}/plans/{plan['id']}", headers=headers, json={"name": "P2"})
    await platform.put(f"{url}/plan", headers=headers, json={"plan_id": plan["id"]})
    await platform.put(f"{url}/modules/fees", headers=headers, json={"enabled": True})
    await platform.patch(f"{url}/branding", headers=headers, json={"show_powered_by": False})
    await platform.post(f"{url}/suspend", headers=headers, json={"reason": "audit test"})
    await platform.post(f"{url}/reactivate", headers=headers, json={"reason": "audit test"})
    flag = f"test_{uuid4().hex[:8]}"
    await platform.post(f"{P}/flags", headers=headers, json={"key": flag})
    await put_stage(platform, headers, flag, "pilot")
    await platform.put(f"{P}/flags/{flag}/pilots/{a.id}", headers=headers)
    await platform.delete(f"{P}/flags/{flag}/pilots/{a.id}", headers=headers)
    created = await create_school(platform, admin, headers)
    # Reads and rejected writes leave nothing behind.
    await platform.get(f"{P}/schools", headers=headers)
    await platform.get(f"{P}/flags", headers=headers)
    await platform.post(f"{url}/suspend", headers=headers, json={"reason": "x"})  # 422: too short
    await platform.delete(f"{P}/plans/{uuid4()}", headers=headers)  # 404
    assert await audit_actions(owner_engine, admin) == [
        "admin.login",
        "plan.create",
        "plan.update",
        "school.plan",
        "school.module",
        "school.branding",
        "school.suspend",
        "school.reactivate",
        "flag.create",
        "flag.stage",
        "flag.pilot_add",
        "flag.pilot_remove",
        "school.create",
    ]
    r = await platform.get(
        f"{P}/audit", headers=headers, params={"tenant_id": str(a.id), "action": "school.suspend"}
    )
    entry = r.json()["items"][0]
    assert (entry["actor_email"], entry["reason"]) == (admin.email, "audit test")
    assert (entry["before"], entry["after"]) == ({"status": "active"}, {"status": "suspended"})
    page = await platform.get(
        f"{P}/audit", headers=headers, params={"tenant_id": created["school"]["id"]}
    )
    assert page.json()["total"] == 1
    assert (await platform.get(f"{P}/audit")).status_code == 401


async def test_platform_audit_log_is_append_only(
    platform_engine: AsyncEngine, platform: httpx.AsyncClient, admin: Admin
) -> None:
    headers = await sign_in(platform, admin)
    await platform.post(f"{P}/flags", headers=headers, json={"key": f"test_{uuid4().hex[:8]}"})
    for sql in (
        "UPDATE platform_audit_log SET reason = 'x'",
        "DELETE FROM platform_audit_log",
        "TRUNCATE platform_audit_log",
    ):
        with pytest.raises(DBAPIError, match="permission denied"):
            async with platform_engine.begin() as conn:
                await conn.execute(text(sql))
    async with platform_engine.connect() as conn:  # it can read what it wrote
        count = (await conn.execute(text("SELECT count(*) FROM platform_audit_log"))).scalar_one()
    assert count >= 1


# ---- database roles ----


async def test_platform_role_is_not_a_superuser(platform_engine: AsyncEngine) -> None:
    async with platform_engine.connect() as conn:
        me = (
            await conn.execute(
                text(
                    "SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,"
                    " rolreplication FROM pg_roles WHERE rolname = current_user"
                )
            )
        ).one()
        assert me.rolname == "fss_platform"
        assert (me.rolsuper, me.rolcreaterole, me.rolcreatedb, me.rolreplication) == (False,) * 4
        assert me.rolbypassrls is True  # sees every school (DB-ARCHITECTURE section 2)
        # Not a table owner: cannot change grants, policies or RLS settings.
        owned = (
            await conn.execute(
                text(
                    "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"
                    " AND tableowner = current_user"
                )
            )
        ).scalar_one()
        assert owned == 0
    for sql in (
        "ALTER TABLE tenants DISABLE ROW LEVEL SECURITY",
        "DROP TABLE tenants",
        "DELETE FROM tenants",
        "DELETE FROM users",
        "SELECT * FROM refresh_tokens",
        "SELECT * FROM password_reset_tokens",
        "SELECT * FROM audit_log",
    ):
        with pytest.raises(DBAPIError):
            async with platform_engine.begin() as conn:
                await conn.execute(text(sql))


async def test_school_role_cannot_touch_platform_tables(app_engine: AsyncEngine) -> None:
    for table in ("super_admins", "plans", "subscriptions", "platform_audit_log"):
        for sql in (
            f"SELECT * FROM {table}",  # noqa: S608
            f"DELETE FROM {table}",  # noqa: S608
            f"INSERT INTO {table} DEFAULT VALUES",  # noqa: S608
        ):
            with pytest.raises(DBAPIError, match="permission denied"):
                async with app_engine.begin() as conn:
                    await conn.execute(text(sql))


async def test_subscriptions_are_isolated_per_school(
    owner_engine: AsyncEngine, platform: httpx.AsyncClient, admin: Admin
) -> None:
    headers = await sign_in(platform, admin)
    plan_body = {"key": f"test-{uuid4().hex[:8]}", "name": "P"}
    plan = (await platform.post(f"{P}/plans", headers=headers, json=plan_body)).json()
    ids = []
    for _ in range(2):
        school = (await create_school(platform, admin, headers, plan_id=plan["id"]))["school"]
        ids.append(UUID(school["id"]))
    for tid in ids:
        async with owner_engine.begin() as conn:  # FORCE RLS binds the owner too
            await set_context(conn, tid)
            seen = {r[0] for r in await conn.execute(text("SELECT tenant_id FROM subscriptions"))}
        assert seen == {tid}
    async with owner_engine.begin() as conn:
        await set_context(conn, None)
        assert (await conn.execute(text("SELECT count(*) FROM subscriptions"))).scalar_one() == 0


async def test_every_platform_route_requires_a_super_admin(platform: httpx.AsyncClient) -> None:
    """Auth by default: only the two login steps are public."""
    public = {f"{P}/auth/login", f"{P}/auth/totp"}
    checked = 0
    for path, item in platform_app.openapi()["paths"].items():
        if path in public:
            continue
        for method in item:
            url = path.replace("{tenant_id}", str(uuid4())).replace("{plan_id}", str(uuid4()))
            url = url.replace("{key}", "k").replace("{module_key}", "students")
            r = await platform.request(method.upper(), url, json={})
            assert r.status_code == 401, (method, path)
            checked += 1
    assert checked >= 20


async def test_platform_role_cannot_read_password_hashes(platform_engine: AsyncEngine) -> None:
    for sql in (
        "SELECT password_hash FROM users",
        "SELECT * FROM users",
        "UPDATE super_admins SET password_hash = 'x'",
        "UPDATE super_admins SET totp_secret = 'x'",
        "UPDATE super_admins SET status = 'active'",
    ):
        with pytest.raises(DBAPIError):
            async with platform_engine.begin() as conn:
                await conn.execute(text(sql))
    async with platform_engine.connect() as conn:  # the columns it does need still work
        await conn.execute(text("SELECT tenant_id, id, last_login_at FROM users LIMIT 1"))


async def test_reserved_slugs_and_hosts_are_refused(
    platform: httpx.AsyncClient, admin: Admin
) -> None:
    h = await sign_in(platform, admin)
    for body in (
        {"slug": "admin", "name": "X"},
        {"slug": "www", "name": "X"},
        {"slug": f"ok-{uuid4().hex[:8]}", "name": "X", "host": "api.example.pk"},
        {"slug": f"ok-{uuid4().hex[:8]}", "name": "X", "host": "mail.localhost"},
    ):
        r = await platform.post(f"{P}/schools", headers=h, json=body)
        assert r.status_code == 422, (body, r.text)


async def test_failed_logins_and_lockout_are_audited(
    platform: httpx.AsyncClient, admin: Admin, owner_engine: AsyncEngine
) -> None:
    for _ in range(5):
        r = await platform.post(
            f"{P}/auth/login", json={"email": admin.email, "password": "wrong-wrong-wrong"}
        )
        assert r.status_code == 401
    async with owner_engine.begin() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT action, target, before, after, reason FROM platform_audit_log"
                    " WHERE actor_id = :a"
                ),
                {"a": admin.id},
            )
        ).all()
    actions = [r.action for r in rows]
    assert actions.count("admin.login_failed") == 5
    assert actions.count("admin.locked") == 1
    assert all("wrong-wrong" not in str(tuple(r)) for r in rows)


async def test_console_counts_and_switching_a_module_keeps_the_cap(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    platform: httpx.AsyncClient,
    admin: Admin,
) -> None:
    h = await sign_in(platform, admin)
    created = (await create_school(platform, admin, h))["school"]
    assert (created["students_count"], created["students_cap"], created["over_cap"]) == (
        0,
        None,
        False,
    )
    sid = created["id"]
    one = f"{P}/schools/{sid}"
    module = f"{one}/modules/students"

    async def put(**payload: object) -> Any:
        r = await platform.put(module, headers=h, json=payload)
        assert r.status_code == 200, r.text
        return next(m for m in r.json() if m["module_key"] == "students")

    async def state() -> tuple[Any, ...]:
        detail = (await platform.get(one, headers=h)).json()
        listed = await platform.get(f"{P}/schools", headers=h, params={"q": created["slug"]})
        [row] = listed.json()["items"]
        got = (detail["students_count"], detail["students_cap"], detail["over_cap"])
        assert got == (row["students_count"], row["students_cap"], row["over_cap"])
        return got

    await put(enabled=True, limits={"students_cap": 2})
    async with owner_engine.begin() as conn:
        await set_context(conn, UUID(sid), TEST_USER_ID)
        branch = (await conn.execute(text("SELECT id FROM branches"))).scalar_one()
        family = (
            await conn.execute(text("INSERT INTO families (family_no) VALUES ('F1') RETURNING id"))
        ).scalar_one()
        for no, status in (("1", "active"), ("2", "active"), ("3", "alumni")):
            await conn.execute(
                text(
                    "INSERT INTO students (branch_id, admission_no, family_id, first_name, status)"
                    " VALUES (:b, :n, :f, 'Kid', :s)"
                ),
                {"b": branch, "n": no, "f": family, "s": status},
            )
    assert await state() == (2, 2, False)  # at the cap is not over it
    await put(enabled=True, limits={"students_cap": 1})
    assert await state() == (2, 1, True)

    for enabled in (False, True):  # the switch alone never drops the limit
        assert (await put(enabled=enabled))["limits"] == {"students_cap": 1}
    assert await state() == (2, 1, True)
    assert (await put(enabled=True, limits={}))["limits"] == {}
    assert await state() == (2, None, False)


async def test_platform_role_sees_only_school_and_status_of_students(
    platform_engine: AsyncEngine,
) -> None:
    async with platform_engine.connect() as conn:
        await conn.execute(text("SELECT tenant_id, status, count(*) FROM students GROUP BY 1, 2"))
    for sql in (
        "SELECT id FROM students",
        "SELECT first_name FROM students",
        "SELECT * FROM students",
        "UPDATE students SET status = 'alumni'",
        "DELETE FROM students",
    ):
        with pytest.raises(DBAPIError):
            async with platform_engine.begin() as conn:
                await conn.execute(text(sql))
