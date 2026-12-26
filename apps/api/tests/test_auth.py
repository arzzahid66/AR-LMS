"""M1 auth: per-school login, tokens, lockout, password change/reset, auth by default (T1)."""

import asyncio
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID, uuid4

import httpx
import jwt
import pytest
from argon2 import PasswordHasher
from fastapi import HTTPException, Request
from fastapi.routing import iter_route_contexts
from sqlalchemy import event, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app import auth as auth_api
from app.auth import INVALID_LOGIN
from app.core.config import get_settings
from app.core.gate import FairQueue
from app.core.mailer import get_mailer
from app.core.passwords import hash_password, verify_password_async
from app.core.tenancy import Auth, TenantDB, tenant_transaction
from app.core.tokens import create_access_token, decode_access_token
from app.main import app
from tests.conftest import TEST_PASSWORD, TEST_USER_ID, TEST_USERNAME, School, set_context

pytestmark = pytest.mark.anyio

NEW_PASSWORD = "brand-new-secret-77"  # noqa: S105 (test value)


async def _login(
    client: httpx.AsyncClient,
    school: School,
    username: str = TEST_USERNAME,
    password: str = TEST_PASSWORD,
) -> httpx.Response:
    return await client.post(
        "/api/v1/auth/login",
        headers={"Host": school.host},
        json={"username": username, "password": password},
    )


def _bearer(school: School, access_token: str) -> dict[str, str]:
    return {"Host": school.host, "Authorization": f"Bearer {access_token}"}


async def _add_user(
    owner: AsyncEngine, school: School, username: str, password_hash: str, **cols: Any
) -> UUID:
    uid = uuid4()
    extra = "".join(f", {k}" for k in cols)
    params = "".join(f", :{k}" for k in cols)
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                f"INSERT INTO users (id, username, password_hash{extra})"  # noqa: S608 (test)
                f" VALUES (:id, :u, :h{params})"
            ),
            {"id": uid, "u": username, "h": password_hash, **cols},
        )
    return uid


async def _user_row(owner: AsyncEngine, school: School, user_id: UUID) -> Any:
    async with owner.begin() as conn:
        await set_context(conn, school.id)
        return (
            await conn.execute(
                text(
                    "SELECT password_hash, failed_login_count, locked_until, last_login_at,"
                    " must_change_password, token_version FROM users WHERE id = :id"
                ),
                {"id": user_id},
            )
        ).one()


class CapturingMailer:
    def __init__(self) -> None:
        self.sent: list[tuple[UUID, UUID, str]] = []

    def send_password_reset(self, tenant_id: UUID, user_id: UUID, token: str) -> None:
        self.sent.append((tenant_id, user_id, token))


@pytest.fixture
def mailer() -> Iterator[CapturingMailer]:
    m = CapturingMailer()
    app.dependency_overrides[get_mailer] = lambda: m
    yield m
    app.dependency_overrides.pop(get_mailer, None)


# ---- login ----


async def test_login_and_me(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    resp = await _login(client, a, username="STAFF")  # usernames are case-insensitive
    assert resp.status_code == 200
    body = resp.json()
    assert body["token_type"] == "bearer"  # noqa: S105
    assert body["expires_in"] == get_settings().access_token_minutes * 60
    assert body["must_change_password"] is False
    assert body["refresh_token"] and body["refresh_expires_in"] > body["expires_in"]

    me = await client.get("/api/v1/auth/me", headers=_bearer(a, body["access_token"]))
    assert me.status_code == 200
    me_body = me.json()
    assert (me_body["id"], me_body["username"], me_body["must_change_password"]) == (
        str(a.user_id),
        "staff",
        False,
    )
    assert [r["key"] for r in me_body["roles"]] == ["admin"]
    assert me_body["allowed_branch_ids"] is None
    assert (await _user_row(owner_engine, a, a.user_id)).last_login_at is not None


async def test_login_errors_are_generic(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    await _add_user(owner_engine, a, "gone", hash_password(TEST_PASSWORD), status="disabled")
    for username, password in (
        (TEST_USERNAME, "wrong-password-123"),
        ("nobody", TEST_PASSWORD),
        ("gone", TEST_PASSWORD),
    ):
        resp = await _login(client, a, username, password)
        assert resp.status_code == 401, username
        assert resp.json() == {"detail": INVALID_LOGIN}


async def test_login_is_per_school(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """Same username in two schools = two different people with their own passwords."""
    a, b = two_schools
    await _add_user(owner_engine, a, "ali", hash_password("password-of-ali-in-a"))
    await _add_user(owner_engine, b, "ali", hash_password("password-of-ali-in-b"))
    assert (await _login(client, a, "ali", "password-of-ali-in-a")).status_code == 200
    assert (await _login(client, b, "ali", "password-of-ali-in-b")).status_code == 200
    assert (await _login(client, a, "ali", "password-of-ali-in-b")).status_code == 401
    assert (await _login(client, b, "ali", "password-of-ali-in-a")).status_code == 401


async def test_lockout_after_failures_is_per_school(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    attempts = get_settings().max_failed_logins
    for i in range(attempts):
        resp = await _login(client, a, password=f"wrong-password-{i}")
        assert resp.status_code == 401
    row = await _user_row(owner_engine, a, a.user_id)
    assert row.locked_until is not None
    # Locked: even the right password is refused, in the words of a wrong one (no probing).
    resp = await _login(client, a)
    assert resp.status_code == 401
    assert resp.json() == (await _login(client, a, "nobody")).json() == {"detail": INVALID_LOGIN}
    # B's `staff` is a different user: unaffected.
    assert (await _login(client, b)).status_code == 200

    # After the lock expires, login works and resets the counters.
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("UPDATE users SET locked_until = now() - interval '1 second'"))
    assert (await _login(client, a)).status_code == 200
    row = await _user_row(owner_engine, a, a.user_id)
    assert (row.failed_login_count, row.locked_until) == (0, None)


async def test_parallel_wrong_logins_lock_exactly(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    attempts = get_settings().max_failed_logins
    resps = await asyncio.gather(
        *(_login(client, a, password=f"wrong-parallel-{i}") for i in range(attempts * 2))
    )
    assert [r.status_code for r in resps] == [401] * (attempts * 2)
    row = await _user_row(owner_engine, a, a.user_id)
    # Serialised by the row lock: `attempts` guesses lock the account and the later ones are
    # not counted again (a second round would have left the counter at 0 or locked it anew).
    assert row.locked_until is not None and row.failed_login_count == 0
    assert (await _login(client, a)).status_code == 401


async def test_failed_logins_below_limit_reset_on_success(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    for _ in range(get_settings().max_failed_logins - 1):
        assert (await _login(client, a, password="wrong-password-x")).status_code == 401  # noqa: S106
    assert (await _user_row(owner_engine, a, a.user_id)).failed_login_count == 4
    assert (await _login(client, a)).status_code == 200
    assert (await _user_row(owner_engine, a, a.user_id)).failed_login_count == 0


async def test_old_hash_is_upgraded_on_login(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    weak = PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1).hash("old-params-pass-1")
    uid = await _add_user(owner_engine, a, "legacy", weak)
    assert (await _login(client, a, "legacy", "old-params-pass-1")).status_code == 200
    new_hash = (await _user_row(owner_engine, a, uid)).password_hash
    assert new_hash != weak and new_hash.startswith("$argon2id$")
    assert (await _login(client, a, "legacy", "old-params-pass-1")).status_code == 200


# ---- access tokens ----


async def test_token_from_school_a_is_401_on_school_b(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    token = (await _login(client, a)).json()["access_token"]
    for path in ("/api/v1/auth/me", "/api/v1/branches", "/api/v1/students"):
        assert (await client.get(path, headers=_bearer(a, token))).status_code == 200, path
        resp = await client.get(path, headers=_bearer(b, token))
        assert resp.status_code == 401, path
        assert resp.json() == {"detail": "not authenticated"}
        assert resp.headers["www-authenticate"] == "Bearer"


async def test_bad_tokens_are_401(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    good, _ = create_access_token(a.user_id, a.id, 0)
    forged, _ = create_access_token(uuid4(), a.id, 0)  # valid signature, no such user
    stale, _ = create_access_token(a.user_id, a.id, 1)  # wrong token version
    head, payload, sig = good.split(".")
    tampered = f"{head}.{payload}.{sig[:-2]}{'AA' if sig[-2:] != 'AA' else 'BB'}"
    for auth in (
        None,
        "Bearer",
        "Bearer ",
        f"Basic {good}",
        f"Bearer {tampered}",
        f"Bearer {forged}",
        f"Bearer {stale}",
        "Bearer not.a.jwt",
    ):
        headers = {"Host": a.host} | ({"Authorization": auth} if auth else {})
        resp = await client.get("/api/v1/branches", headers=headers)
        assert resp.status_code == 401, auth
    assert (await client.get("/api/v1/branches", headers=_bearer(a, good))).status_code == 200


async def test_disabled_user_token_stops_working(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("UPDATE users SET status = 'disabled'"))
    assert (await client.get("/api/v1/branches", headers=a.headers())).status_code == 401


# ---- refresh / logout ----


async def test_refresh_rotates_and_detects_reuse(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    first = (await _login(client, a)).json()

    async def refresh(school: School, token: str) -> httpx.Response:
        return await client.post(
            "/api/v1/auth/refresh", headers={"Host": school.host}, json={"refresh_token": token}
        )

    assert (await refresh(b, first["refresh_token"])).status_code == 401  # A's token on B
    second = await refresh(a, first["refresh_token"])
    assert second.status_code == 200
    pair = second.json()
    assert pair["refresh_token"] != first["refresh_token"]
    me = await client.get("/api/v1/auth/me", headers=_bearer(a, pair["access_token"]))
    assert me.status_code == 200

    # Replaying the rotated-out token revokes every session of the user, incl. the new one.
    assert (await refresh(a, first["refresh_token"])).status_code == 401
    assert (await refresh(a, pair["refresh_token"])).status_code == 401
    assert (await refresh(a, "no-such-token")).status_code == 401


async def test_refresh_during_a_reset_waits_for_it_without_deadlock(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    token = (await _login(client, a)).json()["refresh_token"]
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("SET LOCAL lock_timeout = '3s'"))
        # what a reset does: lock the user, later revoke the tokens
        await conn.execute(text("SELECT 1 FROM users WHERE id = :u FOR UPDATE"), {"u": a.user_id})
        refresh = asyncio.create_task(
            client.post(
                "/api/v1/auth/refresh", headers={"Host": a.host}, json={"refresh_token": token}
            )
        )
        await asyncio.sleep(0.5)
        assert not refresh.done()
        await conn.execute(text("UPDATE refresh_tokens SET revoked_at = now()"))
    assert (await refresh).status_code == 401


async def test_expired_refresh_token_is_401(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    token = (await _login(client, a)).json()["refresh_token"]
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("UPDATE refresh_tokens SET expires_at = now()"))
    resp = await client.post(
        "/api/v1/auth/refresh", headers={"Host": a.host}, json={"refresh_token": token}
    )
    assert resp.status_code == 401


async def test_logout_revokes_refresh_token(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    pair = (await _login(client, a)).json()
    resp = await client.post(
        "/api/v1/auth/logout",
        headers=_bearer(a, pair["access_token"]),
        json={"refresh_token": pair["refresh_token"]},
    )
    assert resp.status_code == 204
    resp = await client.post(
        "/api/v1/auth/refresh",
        headers={"Host": a.host},
        json={"refresh_token": pair["refresh_token"]},
    )
    assert resp.status_code == 401
    # Without a body is fine too; without a token is 401.
    assert (await client.post("/api/v1/auth/logout", headers=a.headers())).status_code == 204
    resp = await client.post("/api/v1/auth/logout", headers={"Host": a.host})
    assert resp.status_code == 401


# ---- must change password / change password ----


async def test_must_change_password_flow(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    await _add_user(
        owner_engine, a, "newteacher", hash_password("first-day-pass-1"), must_change_password=True
    )
    pair = (await _login(client, a, "newteacher", "first-day-pass-1")).json()
    assert pair["must_change_password"] is True
    old = _bearer(a, pair["access_token"])

    for path in ("/api/v1/branches", "/api/v1/students"):
        resp = await client.get(path, headers=old)
        assert resp.status_code == 403, path
        assert resp.json() == {"detail": "password change required"}
    assert (await client.get("/api/v1/auth/me", headers=old)).json()["must_change_password"]

    resp = await client.post(
        "/api/v1/auth/change-password",
        headers=old,
        json={"current_password": "first-day-pass-1", "new_password": NEW_PASSWORD},
    )
    assert resp.status_code == 200
    fresh = resp.json()
    assert fresh["must_change_password"] is False
    # Old access and refresh tokens are dead; the new pair works everywhere.
    assert (await client.get("/api/v1/auth/me", headers=old)).status_code == 401
    resp = await client.post(
        "/api/v1/auth/refresh",
        headers={"Host": a.host},
        json={"refresh_token": pair["refresh_token"]},
    )
    assert resp.status_code == 401
    new = _bearer(a, fresh["access_token"])
    assert (await client.get("/api/v1/auth/me", headers=new)).status_code == 200
    assert (await client.get("/api/v1/branches", headers=new)).status_code == 403  # no role yet
    assert (await _login(client, a, "newteacher", "first-day-pass-1")).status_code == 401
    assert (await _login(client, a, "newteacher", NEW_PASSWORD)).status_code == 200


async def test_change_password_errors(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    cases = [
        ("wrong-current-pass", NEW_PASSWORD, "current password is incorrect"),
        (TEST_PASSWORD, "short", "password must be at least 10 characters"),
        (TEST_PASSWORD, "password123", "password is too common"),
        (TEST_PASSWORD, "aaaaaaaaaaaa", "password is too common"),
        (TEST_PASSWORD, "my-staff-password", "password must not contain the username"),
        (TEST_PASSWORD, TEST_PASSWORD, "new password must be different"),
    ]
    for current, new, detail in cases:
        resp = await client.post(
            "/api/v1/auth/change-password",
            headers=a.headers(),
            json={"current_password": current, "new_password": new},
        )
        assert resp.status_code == 400, new
        assert resp.json() == {"detail": detail}, new
    assert (await _login(client, a)).status_code == 200  # nothing changed


# ---- forgot / reset ----


async def _forgot(client: httpx.AsyncClient, school: School, username: str) -> httpx.Response:
    return await client.post(
        "/api/v1/auth/forgot-password", headers={"Host": school.host}, json={"username": username}
    )


async def _reset(
    client: httpx.AsyncClient, school: School, token: str, password: str = NEW_PASSWORD
) -> httpx.Response:
    return await client.post(
        "/api/v1/auth/reset-password",
        headers={"Host": school.host},
        json={"token": token, "new_password": password},
    )


async def test_forgot_password_is_always_202(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    await _add_user(owner_engine, a, "gone", hash_password(TEST_PASSWORD), status="disabled")
    bodies = []
    for username in ("nobody", "gone", "STAFF"):
        resp = await _forgot(client, a, username)
        assert resp.status_code == 202
        bodies.append(resp.json())
    assert bodies == [{"detail": "if the account exists, a reset link has been sent"}] * 3
    assert [(t, u) for t, u, _ in mailer.sent] == [(a.id, a.user_id)]  # only the real one


async def test_reset_password_flow(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, b = two_schools
    session = (await _login(client, a)).json()
    await _forgot(client, a, TEST_USERNAME)
    await _forgot(client, a, TEST_USERNAME)  # two links outstanding
    (_, _, token1), (_, _, token2) = mailer.sent

    assert (await _reset(client, b, token2)).status_code == 400  # A's link on B
    resp = await _reset(client, a, token2, "password123")
    assert resp.status_code == 400 and resp.json() == {"detail": "password is too common"}
    resp = await _reset(client, a, token2)
    assert resp.status_code == 200

    # Single use, and the other outstanding link died with it.
    for token in (token2, token1, "made-up"):
        resp = await _reset(client, a, token, "another-new-pass-9")
        assert resp.status_code == 400
        assert resp.json() == {"detail": "invalid or expired reset link"}
    # Old sessions are gone; the new password works.
    assert (
        await client.get("/api/v1/auth/me", headers=_bearer(a, session["access_token"]))
    ).status_code == 401
    resp = await client.post(
        "/api/v1/auth/refresh",
        headers={"Host": a.host},
        json={"refresh_token": session["refresh_token"]},
    )
    assert resp.status_code == 401
    assert (await _login(client, a)).status_code == 401
    assert (await _login(client, a, password=NEW_PASSWORD)).status_code == 200
    assert (await _login(client, b)).status_code == 200  # B's staff untouched


async def test_reset_clears_lockout_and_must_change(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "UPDATE users SET locked_until = now() + interval '10 minutes',"
                " must_change_password = true"
            )
        )
    await _forgot(client, a, TEST_USERNAME)
    assert (await _reset(client, a, mailer.sent[0][2])).status_code == 200
    resp = await _login(client, a, password=NEW_PASSWORD)
    assert resp.status_code == 200
    assert resp.json()["must_change_password"] is False


async def test_expired_reset_link_is_400(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    await _forgot(client, a, TEST_USERNAME)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("UPDATE password_reset_tokens SET expires_at = now()"))
    assert (await _reset(client, a, mailer.sent[0][2])).status_code == 400


async def test_db_caps_reset_link_lifetime(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    with pytest.raises(DBAPIError, match="check constraint"):
        async with app_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)"
                    " VALUES (:u, :h, now() + interval '31 minutes')"
                ),
                {"u": a.user_id, "h": "ab" * 32},
            )


async def test_db_rejects_plaintext_passwords_and_tokens(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    for sql, params in (
        ("UPDATE users SET password_hash = 'hunter2-plain' WHERE id = :u", {"u": a.user_id}),
        (
            "INSERT INTO refresh_tokens (user_id, token_hash, expires_at)"
            " VALUES (:u, 'raw-token', now() + interval '1 day')",
            {"u": a.user_id},
        ),
    ):
        with pytest.raises(DBAPIError, match="check constraint"):
            async with app_engine.begin() as conn:
                await set_context(conn, a.id, TEST_USER_ID)
                await conn.execute(text(sql), params)


# ---- auth by default (T1) ----

PUBLIC_ROUTES = {
    "/api/v1/tenant",
    "/api/v1/auth/login",
    "/api/v1/auth/refresh",
    "/api/v1/auth/forgot-password",
    "/api/v1/auth/reset-password",
}
MUST_CHANGE_OK_ROUTES = {"/api/v1/auth/me", "/api/v1/auth/change-password", "/api/v1/auth/logout"}


def _api_routes() -> list[tuple[str, str, set[Auth]]]:
    out = []
    for ctx in iter_route_contexts(app.routes):
        dependant = getattr(ctx, "dependant", None)
        if dependant is None or not (ctx.path or "").startswith("/api/v1"):
            continue
        modes: set[Auth] = set()
        stack = list(dependant.dependencies)
        while stack:
            dep = stack.pop()
            mode = getattr(dep.call, "auth", None)
            if isinstance(mode, Auth):
                modes.add(mode)
            stack.extend(dep.dependencies)
        for method in ctx.methods or ():
            out.append((str(ctx.path), method, modes))
    return out


def test_every_api_route_declares_auth() -> None:
    routes = _api_routes()
    assert routes
    by_mode: dict[Auth, set[str]] = {mode: set() for mode in Auth}
    for path, method, modes in routes:
        assert len(modes) == 1, f"{method} {path}: tenant/auth dependency missing or mixed: {modes}"
        by_mode[modes.pop()].add(path)
    assert by_mode[Auth.PUBLIC] == PUBLIC_ROUTES
    assert by_mode[Auth.USER_MUST_CHANGE_OK] == MUST_CHANGE_OK_ROUTES
    assert by_mode[Auth.USER]  # branches, modules, ...


async def test_every_protected_route_is_401_without_token(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    checked = 0
    for path, method, modes in _api_routes():
        if Auth.PUBLIC in modes:
            continue
        url = path.replace("{", "").replace("}", "")  # placeholder params; auth runs first
        resp = await client.request(method, url, headers={"Host": a.host}, json={})
        assert resp.status_code == 401, f"{method} {path}: {resp.status_code}"
        checked += 1
    assert checked >= len(MUST_CHANGE_OK_ROUTES) + 1


@pytest.mark.parametrize(
    ("issued", "expires", "ok"),
    [(5, 900, True), (-900, -5, True), (60, 900, False), (-900, -15, False)],
)
def test_access_token_clock_leeway(issued: int, expires: int, ok: bool) -> None:
    """Offsets in seconds from now: 10 s of drift is tolerated, more is not."""
    now = int(time.time())
    claims = {
        "sub": str(uuid4()),
        "tid": str(uuid4()),
        "jti": str(uuid4()),
        "iat": now + issued,
        "exp": now + expires,
        "ver": 0,
    }
    token = jwt.encode(claims, get_settings().jwt_secret.get_secret_value(), algorithm="HS256")
    assert (decode_access_token(token) is not None) is ok


async def test_no_connection_is_held_while_passwords_are_hashed(
    client: httpx.AsyncClient,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, _ = two_schools
    open_now = 0
    hashed: list[str] = []
    real = tenant_transaction

    @asynccontextmanager
    async def counted(request: Request, mode: Auth) -> AsyncIterator[TenantDB]:
        nonlocal open_now
        async with real(request, mode) as db:
            open_now += 1
            try:
                yield db
            finally:
                open_now -= 1

    def watch(name: str) -> None:
        original = getattr(auth_api, name)

        async def spy(*args: str) -> Any:
            assert open_now == 0, name
            hashed.append(name)
            return await original(*args)

        monkeypatch.setattr(auth_api, name, spy)

    monkeypatch.setattr(auth_api, "tenant_transaction", counted)
    for name in ("verify_password_async", "hash_password_async", "burn_verify_time"):
        watch(name)
    assert (await _login(client, a, "nobody")).status_code == 401
    tokens = (await _login(client, a)).json()
    changed = await client.post(
        "/api/v1/auth/change-password",
        headers=_bearer(a, tokens["access_token"]),
        json={"current_password": TEST_PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert changed.status_code == 200
    await _forgot(client, a, TEST_USERNAME)
    assert (await _reset(client, a, mailer.sent[0][2], NEW_PASSWORD + "x")).status_code == 200
    assert set(hashed) == {"verify_password_async", "hash_password_async", "burn_verify_time"}


async def test_right_guess_that_lands_after_the_lock_is_refused(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, _ = two_schools
    original = verify_password_async

    async def locked_meanwhile(password_hash: str, password: str) -> bool:
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(text("UPDATE users SET locked_until = now() + interval '1 hour'"))
        return await original(password_hash, password)

    monkeypatch.setattr(auth_api, "verify_password_async", locked_meanwhile)
    assert (await _login(client, a)).status_code == 401
    assert (await _user_row(owner_engine, a, a.user_id)).last_login_at is None


async def test_password_queue_keeps_turns_for_other_schools() -> None:
    queue = FairQueue(running=3, per_key_running=2, per_source=3, per_key=4, total=6, wait=0.05)
    release = asyncio.Event()
    started: list[str] = []

    async def use(school: str, ip: str) -> int:
        try:
            async with queue.turn(school, ip):
                started.append(school)
                await release.wait()
        except HTTPException as exc:
            assert exc.headers == {"Retry-After": "5"}
            return exc.status_code
        return 200

    flood = [asyncio.create_task(use("a", "1")) for _ in range(3)]
    await asyncio.sleep(0)
    assert await use("a", "1") == 503  # one address: 3 at most, waiting or running
    flood.append(asyncio.create_task(use("a", "2")))
    await asyncio.sleep(0)
    assert await use("a", "3") == 503  # one school: 4 at most
    other = asyncio.create_task(use("b", "1"))
    await asyncio.sleep(0.01)
    assert started == ["a", "a", "b"]  # the flood never takes every turn
    await asyncio.sleep(0.1)  # the two waiting ones give up
    release.set()
    assert sorted(await asyncio.gather(*flood)) == [200, 200, 503, 503]
    assert await other == 200
    assert await use("a", "1") == 200  # nothing stays counted


async def test_every_failed_login_does_the_same_work(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """Timing must not tell whether an account exists: same statements, no row for a stranger."""
    a, _ = two_schools
    await _add_user(owner_engine, a, "gone", hash_password(TEST_PASSWORD), status="disabled")
    shut = await _add_user(owner_engine, a, "shut", hash_password(TEST_PASSWORD))
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE users SET locked_until = now() + interval '1 hour' WHERE id = :id"),
            {"id": shut},
        )

    async def audit_rows() -> int:
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            return int((await conn.execute(text("SELECT count(*) FROM audit_log"))).scalar_one())

    seen: list[str] = []

    def record(conn: Any, cursor: Any, statement: str, *rest: Any) -> None:
        seen.append(statement)

    async def work(username: str) -> list[str]:
        seen.clear()
        event.listen(Engine, "before_cursor_execute", record)
        try:
            assert (await _login(client, a, username, "wrong-password-1")).status_code == 401
        finally:
            event.remove(Engine, "before_cursor_execute", record)
        return list(seen)

    before = await audit_rows()
    unknown = await work("nobody-1")
    assert unknown and await work("gone") == unknown and await work("shut") == unknown
    assert await work("nobody-2") == unknown
    assert await audit_rows() == before  # nothing to fill with made-up names
    assert await work(TEST_USERNAME) == unknown
    assert await audit_rows() == before + 1  # a real wrong password is still on record
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("UPDATE users SET temp_password_expires_at = now()"))
    assert await work(TEST_USERNAME) == unknown  # an expired temporary password too
