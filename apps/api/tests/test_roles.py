"""M1 slice 2: permissions, branch scope, escalation and last-admin guards, audit redaction."""

from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.passwords import hash_password
from app.core.permissions import PERMISSIONS, SYSTEM_ROLES
from app.core.rbac import grant_role
from app.core.tokens import create_access_token
from app.main import app
from app.modules import REGISTRY
from tests.conftest import TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

API = "/api/v1"
PW = "temp-pass-for-new-user-9"  # noqa: S105 (test value)


def _h(school: School, user_id: UUID) -> dict[str, str]:
    token, _ = create_access_token(user_id, school.id, 0)
    return {"Host": school.host, "Authorization": f"Bearer {token}"}


async def _user_with(
    owner: AsyncEngine, school: School, role_key: str, branch: UUID | None = None
) -> UUID:
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text("INSERT INTO users (id, username, password_hash) VALUES (:id, :u, :h)"),
            {"id": uid, "u": f"{role_key}-{uid.hex[:8]}", "h": hash_password(PW)},
        )
        await grant_role(conn, uid, role_key, branch)
    return uid


def test_catalog_covers_registered_modules() -> None:
    from app.core.permissions import MODULE_AREAS

    assert set(MODULE_AREAS) == {m.key for m in REGISTRY}


def test_every_user_route_requires_a_permission() -> None:
    from fastapi.routing import iter_route_contexts

    from app.core.tenancy import Auth

    exempt = {"/api/v1/auth/me", "/api/v1/auth/change-password", "/api/v1/auth/logout"}
    missing = []
    for ctx in iter_route_contexts(app.routes):
        dep = getattr(ctx, "dependant", None)
        path = str(ctx.path or "")
        if dep is None or not path.startswith("/api/v1") or path in exempt:
            continue
        modes, perms, stack = set(), False, list(dep.dependencies)
        while stack:
            d = stack.pop()
            if isinstance(getattr(d.call, "auth", None), Auth):
                modes.add(d.call.auth)
            perms = perms or hasattr(d.call, "permission") or hasattr(d.call, "parent_only")
            stack.extend(d.dependencies)
        if Auth.USER in modes and not perms:
            missing.append(path)
    assert missing == []


# Each seeded role: which areas it may view (GET -> 200 vs 403).
VIEW_ROUTES = {
    "users.view": f"{API}/users",
    "roles.view": f"{API}/roles",
    "branches.view": f"{API}/branches",
    "sessions.view": f"{API}/academic-sessions",
    "students.view": f"{API}/students",
    "attendance.view": f"{API}/attendance",
    "fees.view": f"{API}/fees",
}


async def test_permission_matrix_per_seeded_role(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("UPDATE tenant_modules SET enabled = true"))
        for m in ("attendance", "fees", "announcements"):
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, :m, true) ON CONFLICT DO NOTHING"
                ),
                {"t": a.id, "m": m},
            )
        await conn.execute(text("UPDATE tenant_modules SET enabled = true"))
    for role_key, (_, perms) in SYSTEM_ROLES.items():
        uid = await _user_with(owner_engine, a, role_key)
        for perm, path in VIEW_ROUTES.items():
            resp = await client.get(path, headers=_h(a, uid))
            expected = 200 if perm in perms else 403
            assert resp.status_code == expected, f"{role_key} {path}: {resp.status_code}"
        me = (await client.get(f"{API}/auth/me", headers=_h(a, uid))).json()
        assert set(me["permissions"]) == set(perms) & set(PERMISSIONS)
        assert me["allowed_branch_ids"] is None or perms == ()
    # manage routes: accountant can't create a branch / role / user
    acc = await _user_with(owner_engine, a, "accountant")
    for path, body in (
        ("/branches", {"name": "X"}),
        ("/roles", {"key": "xx", "name": "X"}),
        ("/users", {"username": "zz", "temporary_password": PW}),
    ):
        assert (await client.post(API + path, headers=_h(a, acc), json=body)).status_code == 403


async def test_branch_scoped_user_cannot_see_or_act_on_other_branch(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    branch_a, branch_b = a.branch_ids
    admin = a.headers()
    # accountant may view branches (edited role), assigned to Branch A only, via the API.
    role = (await client.get(f"{API}/roles", headers=admin)).json()
    acc_role = next(r for r in role if r["key"] == "accountant")
    resp = await client.put(
        f"{API}/roles/{acc_role['id']}/permissions",
        headers=admin,
        json={
            "permissions": [
                "fees.view",
                "fees.manage",
                "students.view",
                "branches.view",
                "branches.manage",
            ]
        },
    )
    assert resp.status_code == 200
    created = await client.post(
        f"{API}/users", headers=admin, json={"username": "acc-a", "temporary_password": PW}
    )
    assert created.status_code == 201
    uid = UUID(created.json()["id"])
    assert created.json()["must_change_password"] is True
    resp = await client.post(
        f"{API}/users/{uid}/roles",
        headers=admin,
        json={"role_id": acc_role["id"], "branch_id": str(branch_a)},
    )
    assert resp.status_code == 201
    async with owner_engine.begin() as conn:  # as if they had already changed the password
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE users SET must_change_password = false WHERE id = :id"), {"id": uid}
        )
    h = _h(a, uid)
    listed = (await client.get(f"{API}/branches", headers=h)).json()
    assert [b["id"] for b in listed] == [str(branch_a)]
    assert (await client.get(f"{API}/branches/{branch_a}", headers=h)).status_code == 200
    # guessing Branch B's id: 404, same as an id that doesn't exist
    for bid in (branch_b, uuid4()):
        assert (await client.get(f"{API}/branches/{bid}", headers=h)).status_code == 404
        resp = await client.patch(f"{API}/branches/{bid}", headers=h, json={"name": "hijack"})
        assert resp.status_code == 404
    assert (
        await client.patch(f"{API}/branches/{branch_a}", headers=h, json={"name": "A2"})
    ).status_code == 200
    # school-wide actions need an all-branches assignment
    assert (
        await client.post(f"{API}/branches", headers=h, json={"name": "New"})
    ).status_code == 403
    # still the same on B's data after all of it
    b_row = (await client.get(f"{API}/branches/{branch_b}", headers=admin)).json()
    assert b_row["name"] != "hijack"
    me = (await client.get(f"{API}/auth/me", headers=h)).json()
    assert me["allowed_branch_ids"] == [str(branch_a)]


async def test_escalation_guards(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    admin = a.headers()
    roles = {r["key"]: r for r in (await client.get(f"{API}/roles", headers=admin)).json()}
    # a custom "hr" role: manages users and roles, nothing else
    resp = await client.post(
        f"{API}/roles",
        headers=admin,
        json={
            "key": "hr",
            "name": "HR",
            "permissions": ["users.view", "users.manage", "roles.view", "roles.manage"],
        },
    )
    assert resp.status_code == 201
    hr_role = resp.json()
    hr = await _user_with(owner_engine, a, "hr")
    target = await _user_with(owner_engine, a, "parent")
    h = _h(a, hr)
    # cannot hand out the admin/principal/accountant roles (permissions they lack)
    for key in ("admin", "principal", "accountant"):
        resp = await client.post(
            f"{API}/users/{target}/roles", headers=h, json={"role_id": roles[key]["id"]}
        )
        assert resp.status_code == 403, key
    # can hand out a role within their own permissions
    resp = await client.post(
        f"{API}/users/{target}/roles", headers=h, json={"role_id": roles["student"]["id"]}
    )
    assert resp.status_code == 201
    # cannot add permissions they lack to a role, nor create a role with them
    resp = await client.put(
        f"{API}/roles/{hr_role['id']}/permissions",
        headers=h,
        json={"permissions": ["users.manage", "roles.manage", "fees.manage"]},
    )
    assert resp.status_code == 403
    resp = await client.post(
        f"{API}/roles",
        headers=h,
        json={"key": "sneaky", "name": "S", "permissions": ["fees.manage"]},
    )
    assert resp.status_code == 403
    # cannot touch or disable someone with more access, nor change their own roles
    admin_uid = a.user_id
    assert (await client.post(f"{API}/users/{admin_uid}/disable", headers=h)).status_code == 403
    assert (
        await client.post(
            f"{API}/users/{hr}/roles", headers=h, json={"role_id": roles["student"]["id"]}
        )
    ).status_code == 403
    # unknown permission keys are rejected; admin role is fixed; system roles can't be deleted
    resp = await client.put(
        f"{API}/roles/{roles['teacher']['id']}/permissions",
        headers=admin,
        json={"permissions": ["fees.delete"]},
    )
    assert resp.status_code == 422
    resp = await client.put(
        f"{API}/roles/{roles['admin']['id']}/permissions", headers=admin, json={"permissions": []}
    )
    assert resp.status_code == 403
    assert (
        await client.delete(f"{API}/roles/{roles['teacher']['id']}", headers=admin)
    ).status_code == 403
    # a role in use can't be deleted; an unused custom one can
    assert (await client.delete(f"{API}/roles/{hr_role['id']}", headers=admin)).status_code == 409
    unused = (
        await client.post(f"{API}/roles", headers=admin, json={"key": "tmp", "name": "Tmp"})
    ).json()
    assert (await client.delete(f"{API}/roles/{unused['id']}", headers=admin)).status_code == 204


async def test_last_admin_guard(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    roles = {r["key"]: r for r in (await client.get(f"{API}/roles", headers=a.headers())).json()}
    second = await _user_with(owner_engine, a, "admin")
    h2 = _h(a, second)
    # two admins: the second may remove/disable the first ...
    me = (await client.get(f"{API}/auth/me", headers=a.headers())).json()
    assert len(me["roles"]) == 1
    # ... but self-changes are refused outright
    assert (await client.post(f"{API}/users/{second}/disable", headers=h2)).status_code == 403
    first_assign = (await client.get(f"{API}/users/{a.user_id}", headers=h2)).json()["roles"][0][
        "id"
    ]
    resp = await client.delete(f"{API}/users/{a.user_id}/roles/{first_assign}", headers=h2)
    assert resp.status_code == 200  # another admin remains
    # now `second` is the only admin: a principal (all permissions) can't disable or demote them
    pr = await _user_with(owner_engine, a, "principal")
    hp = _h(a, pr)
    assert (await client.post(f"{API}/users/{second}/disable", headers=hp)).status_code == 409
    second_assign = (await client.get(f"{API}/users/{second}", headers=hp)).json()["roles"][0]["id"]
    resp = await client.delete(f"{API}/users/{second}/roles/{second_assign}", headers=hp)
    assert resp.status_code == 409
    assert roles["admin"]["is_system"] is True


async def test_disable_user_kills_sessions(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    uid = await _user_with(owner_engine, a, "teacher")
    assert (await client.get(f"{API}/students", headers=_h(a, uid))).status_code in (200, 403)
    assert (await client.post(f"{API}/users/{uid}/disable", headers=a.headers())).status_code == 200
    assert (await client.get(f"{API}/auth/me", headers=_h(a, uid))).status_code == 401
    resp = await client.post(f"{API}/users/{uid}/enable", headers=a.headers())
    assert resp.json()["status"] == "active"


async def test_cross_school_ids_are_refused(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    b_roles = {r["key"]: r for r in (await client.get(f"{API}/roles", headers=b.headers())).json()}
    a_roles = {r["key"]: r for r in (await client.get(f"{API}/roles", headers=a.headers())).json()}
    target = await _user_with(owner_engine, a, "parent")
    # B's role id / branch id / user id used from school A: all 404
    resp = await client.post(
        f"{API}/users/{target}/roles",
        headers=a.headers(),
        json={"role_id": b_roles["student"]["id"]},
    )
    assert resp.status_code == 404
    resp = await client.post(
        f"{API}/users/{target}/roles",
        headers=a.headers(),
        json={"role_id": a_roles["student"]["id"], "branch_id": str(b.branch_ids[0])},
    )
    assert resp.status_code == 404
    assert (await client.get(f"{API}/users/{b.user_id}", headers=a.headers())).status_code == 404
    assert (
        await client.post(f"{API}/users/{b.user_id}/disable", headers=a.headers())
    ).status_code == 404
    assert (
        await client.get(f"{API}/roles/{b_roles['admin']['id']}", headers=a.headers())
    ).status_code == 404
    assert (
        await client.put(
            f"{API}/roles/{b_roles['teacher']['id']}/permissions",
            headers=a.headers(),
            json={"permissions": []},
        )
    ).status_code == 404
    # A's token on B's host is refused, as in slice 1
    assert (
        await client.get(f"{API}/roles", headers={**a.headers(), "Host": b.host})
    ).status_code == 401
    # nothing of B's changed
    after = {r["key"]: r for r in (await client.get(f"{API}/roles", headers=b.headers())).json()}
    assert after["teacher"]["permissions"] == b_roles["teacher"]["permissions"]


async def test_academic_sessions_one_current(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    h = a.headers()
    resp = await client.post(
        f"{API}/academic-sessions",
        headers=h,
        json={
            "name": "2027-28",
            "starts_on": "2027-04-01",
            "ends_on": "2028-03-31",
            "is_current": True,
        },
    )
    assert resp.status_code == 201
    rows = (await client.get(f"{API}/academic-sessions", headers=h)).json()
    assert [r["name"] for r in rows if r["is_current"]] == ["2027-28"]
    old = next(r for r in rows if r["name"] == "2026-27")
    assert (
        await client.post(f"{API}/academic-sessions/{old['id']}/set-current", headers=h)
    ).json()["is_current"]
    rows = (await client.get(f"{API}/academic-sessions", headers=h)).json()
    assert [r["name"] for r in rows if r["is_current"]] == ["2026-27"]
    bad = {"name": "bad", "starts_on": "2027-01-02", "ends_on": "2027-01-01"}
    assert (await client.post(f"{API}/academic-sessions", headers=h, json=bad)).status_code == 422
    dup = {"name": "2026-27", "starts_on": "2030-01-01", "ends_on": "2030-12-31"}
    assert (await client.post(f"{API}/academic-sessions", headers=h, json=dup)).status_code == 409


async def test_branch_deactivate_not_delete(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    main, other = a.branch_ids
    h = a.headers()
    assert (
        await client.patch(f"{API}/branches/{main}", headers=h, json={"is_active": False})
    ).status_code == 409
    resp = await client.patch(f"{API}/branches/{other}", headers=h, json={"is_active": False})
    assert resp.status_code == 200 and resp.json()["is_active"] is False
    assert (await client.delete(f"{API}/branches/{other}", headers=h)).status_code == 405


async def test_audit_redacts_password_hash(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    resp = await client.post(
        f"{API}/users", headers=a.headers(), json={"username": "audited", "temporary_password": PW}
    )
    uid = resp.json()["id"]
    await client.post(f"{API}/users/{uid}/disable", headers=a.headers())
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        rows = (
            await conn.execute(
                text(
                    "SELECT action, before::text AS b, after::text AS a, after -> 'status' AS st"
                    " FROM audit_log WHERE table_name = 'users' AND row_id = :id ORDER BY at, id"
                ),
                {"id": uid},
            )
        ).all()
        role_rows = (
            await conn.execute(
                text(
                    "SELECT count(*) FROM audit_log"
                    " WHERE table_name IN ('roles','role_permissions')"
                )
            )
        ).scalar_one()
    assert [r.action for r in rows] == ["INSERT", "UPDATE"]
    for r in rows:
        for blob in (r.a, r.b):
            assert blob is None or ("password_hash" not in blob and "argon2" not in blob)
    assert rows[1].st == "disabled"
    assert role_rows > 0


async def test_role_edit_needs_grant_over_removed_permissions(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    admin = a.headers()
    roles = {r["key"]: r for r in (await client.get(f"{API}/roles", headers=admin)).json()}
    resp = await client.post(
        f"{API}/roles",
        headers=admin,
        json={"key": "rolemgr", "name": "RM", "permissions": ["roles.view", "roles.manage"]},
    )
    assert resp.status_code == 201
    h = _h(a, await _user_with(owner_engine, a, "rolemgr"))
    for key in ("principal", "accountant"):
        resp = await client.put(
            f"{API}/roles/{roles[key]['id']}/permissions", headers=h, json={"permissions": []}
        )
        assert resp.status_code == 403, key
    # removing one permission they do not hold is refused too
    keep = [p for p in roles["accountant"]["permissions"] if p != "fees.manage"]
    resp = await client.put(
        f"{API}/roles/{roles['accountant']['id']}/permissions",
        headers=h,
        json={"permissions": keep},
    )
    assert resp.status_code == 403
    # permissions they do hold can still be changed
    custom = (
        await client.post(
            f"{API}/roles",
            headers=admin,
            json={"key": "tmp2", "name": "T", "permissions": ["roles.view", "roles.manage"]},
        )
    ).json()
    resp = await client.put(
        f"{API}/roles/{custom['id']}/permissions", headers=h, json={"permissions": ["roles.view"]}
    )
    assert resp.status_code == 200 and resp.json()["permissions"] == ["roles.view"]


async def test_system_role_rename_blocked(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    h = a.headers()
    roles = {r["key"]: r for r in (await client.get(f"{API}/roles", headers=h)).json()}
    resp = await client.patch(
        f"{API}/roles/{roles['teacher']['id']}", headers=h, json={"name": "Administrator"}
    )
    assert resp.status_code == 403
    custom = (await client.post(f"{API}/roles", headers=h, json={"key": "c1", "name": "C"})).json()
    resp = await client.patch(f"{API}/roles/{custom['id']}", headers=h, json={"name": "D"})
    assert resp.status_code == 200 and resp.json()["name"] == "D"


async def test_branch_activation_needs_all_branches_grant(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    _, other = a.branch_ids
    uid = await _user_with(owner_engine, a, "principal", other)
    h = _h(a, uid)
    resp = await client.patch(f"{API}/branches/{other}", headers=h, json={"is_active": False})
    assert resp.status_code == 403
    resp = await client.patch(f"{API}/branches/{other}", headers=h, json={"name": "Renamed"})
    assert resp.status_code == 200
