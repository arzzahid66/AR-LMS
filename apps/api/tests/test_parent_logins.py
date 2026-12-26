"""Parent logins and the parent portal API (handoff m2-parent-login): two schools, two
branches, two guardians in one family where only one is linked to a child."""

import asyncio
import json
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.routing import iter_route_contexts
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.passwords import hash_password_async
from app.core.rbac import grant_role
from app.core.tokens import create_access_token
from app.main import app
from app.modules.students import parents
from tests.conftest import TEST_PASSWORD, TEST_USER_ID, School, set_context

API = "/api/v1"
S = f"{API}/students"
pytestmark = pytest.mark.anyio


@pytest.fixture
async def schools(
    owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> AsyncIterator[tuple[School, School]]:
    """Every module on and `parent_portal` on for both schools; the flag stage is restored."""
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        before = (
            await conn.execute(text("SELECT stage FROM feature_flags WHERE key = 'parent_portal'"))
        ).scalar_one()
        await conn.execute(
            text("UPDATE feature_flags SET stage = 'pilot' WHERE key = 'parent_portal'")
        )
    for school in two_schools:
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            for m in ("attendance", "fees", "announcements"):
                await conn.execute(
                    text(
                        "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                        " VALUES (:t, :m, true) ON CONFLICT DO NOTHING"
                    ),
                    {"t": school.id, "m": m},
                )
            await conn.execute(text("UPDATE tenant_modules SET enabled = true"))
            await conn.execute(
                text(
                    "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                    " VALUES (:t, 'parent_portal') ON CONFLICT DO NOTHING"
                ),
                {"t": school.id},
            )
    yield two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        await conn.execute(
            text("UPDATE feature_flags SET stage = :s WHERE key = 'parent_portal'"), {"s": before}
        )


def _h(school: School, user_id: UUID, version: int = 0) -> dict[str, str]:
    token, _ = create_access_token(user_id, school.id, version)
    return {"Host": school.host, "Authorization": f"Bearer {token}"}


async def _staff(
    owner: AsyncEngine, school: School, role: str, branch: UUID | None = None
) -> dict[str, str]:
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO users (id, username, password_hash)"
                " SELECT :id, :u, password_hash FROM users WHERE id = :s"
            ),
            {"id": uid, "u": f"{role}-{uid.hex[:8]}", "s": school.user_id},
        )
        await grant_role(conn, uid, role, branch)
    return _h(school, uid)


@dataclass
class Family:
    first: str  # student in branch 0
    second: str  # sibling in branch 1
    father: str  # linked to both
    uncle: str  # added on the first child only


async def _family(client: httpx.AsyncClient, school: School, phone: str) -> Family:
    h = school.headers()
    father = {"first_name": "Aslam", "relation": "father", "phone": phone, "cnic": "35202-1"}
    a = await client.post(
        S,
        headers=h,
        json={"first_name": "Ali", "branch_id": str(school.branch_ids[0]), "guardians": [father]},
    )
    assert a.status_code == 201, a.text
    b = await client.post(
        S,
        headers=h,
        json={
            "first_name": "Sara",
            "branch_id": str(school.branch_ids[1]),
            "family_id": a.json()["family"]["id"],
        },
    )
    assert b.status_code == 201, b.text
    c = await client.post(
        f"{S}/{a.json()['id']}/guardians",
        headers=h,
        json={"first_name": "Chacha", "relation": "uncle", "phone": phone},
    )
    assert c.status_code == 201, c.text
    ids = {g["first_name"]: g["id"] for g in c.json()["guardians"]}
    return Family(a.json()["id"], b.json()["id"], ids["Aslam"], ids["Chacha"])


def _login_url(guardian: str, action: str = "") -> str:
    return f"{S}/guardians/{guardian}/login" + (f"/{action}" if action else "")


async def _create(
    client: httpx.AsyncClient, school: School, guardian: str, **body: str
) -> httpx.Response:
    return await client.post(_login_url(guardian), headers=school.headers(), json=body)


async def _sign_in(
    client: httpx.AsyncClient, school: School, username: str, password: str
) -> httpx.Response:
    return await client.post(
        f"{API}/auth/login",
        headers={"Host": school.host},
        json={"username": username, "password": password},
    )


async def _parent(
    client: httpx.AsyncClient, school: School, guardian: str
) -> tuple[dict[str, str], dict[str, str]]:
    """Create the login, sign in, change the password: (headers, token pair)."""
    made = await _create(client, school, guardian)
    assert made.status_code == 201, made.text
    temp = made.json()["temporary_password"]
    tokens = (await _sign_in(client, school, made.json()["login"]["username"], temp)).json()
    assert tokens["must_change_password"] is True
    h = {"Host": school.host, "Authorization": f"Bearer {tokens['access_token']}"}
    blocked = await client.get(f"{API}/parent/children", headers=h)
    assert blocked.status_code == 403 and "password change" in blocked.text
    pair = (
        await client.post(
            f"{API}/auth/change-password",
            headers=h,
            json={"current_password": temp, "new_password": "my-own-new-password-7"},
        )
    ).json()
    return {"Host": school.host, "Authorization": f"Bearer {pair['access_token']}"}, pair


async def _children(client: httpx.AsyncClient, h: dict[str, str]) -> list[str]:
    r = await client.get(f"{API}/parent/children", headers=h)
    assert r.headers["cache-control"] == "no-store"
    assert r.status_code == 200, r.text
    return [c["id"] for c in r.json()]


async def test_create_login_and_parent_sees_only_linked_children(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, b = schools
    fam, other = await _family(client, a, "+92 300 1234567"), await _family(client, b, "0300")
    state = (await client.get(_login_url(fam.father), headers=a.headers())).json()
    assert state["state"] == "none" and state["suggested_username"] == "03001234567"

    made = await _create(client, a, fam.father)
    assert made.status_code == 201
    assert made.headers["cache-control"] == "no-store"
    temp = made.json()["temporary_password"]
    login = made.json()["login"]
    assert login["username"] == "03001234567" and login["state"] == "active"
    assert login["must_change_password"] is True and login["manageable"] is True
    assert {c["id"] for c in login["children"]} == {fam.first, fam.second}
    assert login["unlinked_siblings"] == []
    # the password is in no later response and not in the audit log
    again = await client.get(_login_url(fam.father), headers=a.headers())
    assert temp not in again.text
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        log = (await conn.execute(text("SELECT row_to_json(l)::text FROM audit_log l"))).scalars()
        dump = "".join(log)
    assert temp not in dump and "argon2" not in dump and "03001234567" in dump

    assert (await _create(client, a, fam.father)).status_code == 409  # already has one
    # the uncle shares the phone and was added on Ali only
    state = (await client.get(_login_url(fam.uncle), headers=a.headers())).json()
    assert state["suggested_username"].startswith("fam-")
    assert [c["id"] for c in state["unlinked_siblings"]] == [fam.second]
    clash = await _create(client, a, fam.uncle, username="03001234567")
    assert clash.status_code == 409 and clash.json()["detail"] == "username already taken"
    assert clash.json()["suggested_username"] == state["suggested_username"]

    theirs, _ = await _parent(client, b, other.father)  # the other school: same code paths
    assert set(await _children(client, theirs)) == {other.first, other.second}
    uncle, _ = await _parent(client, a, fam.uncle)
    assert await _children(client, uncle) == [fam.first]
    body = (await client.get(f"{API}/parent/children", headers=uncle)).json()
    assert set(body[0]) == {
        "id",
        "admission_no",
        "first_name",
        "last_name",
        "status",
        "branch_name",
        "class_name",
        "section_name",
    }
    assert "35202" not in json.dumps(body)

    # linking the sibling is an explicit office act; idempotent
    url = f"{S}/{fam.second}/guardians/{fam.uncle}"
    for _ in range(2):
        linked = await client.post(url, headers=a.headers())
        assert linked.status_code == 200
    assert set(await _children(client, uncle)) == {fam.first, fam.second}

    # a student who left stays listed with the status
    await client.put(f"{S}/{fam.first}/status", headers=a.headers(), json={"status": "inactive"})
    rows = (await client.get(f"{API}/parent/children", headers=uncle)).json()
    assert {r["id"]: r["status"] for r in rows}[fam.first] == "inactive"
    # a removed link disappears at once
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text("DELETE FROM student_guardians WHERE guardian_id = :g"), {"g": fam.uncle}
        )
    assert await _children(client, uncle) == []


async def test_reset_disable_enable_end_sessions(
    client: httpx.AsyncClient, schools: tuple[School, School]
) -> None:
    a, _ = schools
    fam = await _family(client, a, "03111111111")
    h, pair = await _parent(client, a, fam.father)

    async def dead(headers: dict[str, str], refresh: str) -> None:
        assert (await client.get(f"{API}/parent/children", headers=headers)).status_code == 401
        r = await client.post(
            f"{API}/auth/refresh", headers={"Host": a.host}, json={"refresh_token": refresh}
        )
        assert r.status_code == 401

    reset = await client.post(_login_url(fam.father, "reset-password"), headers=a.headers())
    assert reset.status_code == 200 and reset.headers["cache-control"] == "no-store"
    assert reset.json()["login"]["must_change_password"] is True
    await dead(h, pair["refresh_token"])
    temp = reset.json()["temporary_password"]
    assert (await _sign_in(client, a, "03111111111", "my-own-new-password-7")).status_code == 401
    fresh = (await _sign_in(client, a, "03111111111", temp)).json()

    off = await client.post(_login_url(fam.father, "disable"), headers=a.headers())
    assert off.status_code == 200 and off.json()["state"] == "disabled"
    await dead(
        {"Host": a.host, "Authorization": f"Bearer {fresh['access_token']}"},
        fresh["refresh_token"],
    )
    assert (await _sign_in(client, a, "03111111111", temp)).status_code == 401
    on = await client.post(_login_url(fam.father, "enable"), headers=a.headers())
    assert on.json()["state"] == "active"
    assert (await _sign_in(client, a, "03111111111", temp)).status_code == 200
    for action in ("reset-password", "disable", "enable"):  # no login yet
        r = await client.post(_login_url(fam.uncle, action), headers=a.headers())
        assert r.status_code == 409


async def test_account_with_another_role_is_never_touched(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _ = schools
    fam = await _family(client, a, "03222222222")
    h, _pair = await _parent(client, a, fam.father)
    me = (await client.get(f"{API}/auth/me", headers=h)).json()
    assert [r["key"] for r in me["roles"]] == ["parent"] and me["permissions"] == []
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await grant_role(conn, UUID(me["id"]), "teacher", a.branch_ids[0])
    for action in ("reset-password", "disable", "enable"):
        r = await client.post(_login_url(fam.father, action), headers=a.headers())
        assert r.status_code == 403, action
    state = (await client.get(_login_url(fam.father), headers=a.headers())).json()
    assert state["manageable"] is False and state["state"] == "active"
    assert await _children(client, h)  # the session was left alone

    # the parent role can't be given office permissions
    roles = (await client.get(f"{API}/roles", headers=a.headers())).json()
    parent_role = next(r["id"] for r in roles if r["key"] == "parent")
    r = await client.put(
        f"{API}/roles/{parent_role}/permissions",
        headers=a.headers(),
        json={"permissions": ["students.view"]},
    )
    assert r.status_code == 403
    # and if a row got there some other way, no login is made or reset
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " VALUES (:r, 'students.view')"
            ),
            {"r": parent_role},
        )
    assert (await _create(client, a, fam.uncle)).status_code == 409


async def test_permissions_branches_and_other_school(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, b = schools
    fam = await _family(client, a, "03333333333")
    assert (await _create(client, a, fam.father)).status_code == 201
    url = _login_url(fam.father)

    # view only: the state, nothing that would give the phone away
    teacher = await _staff(owner_engine, a, "teacher")
    state = (await client.get(url, headers=teacher)).json()
    assert state["state"] == "active"
    assert state["username"] is None and state["last_login_at"] is None
    assert "03333333333" not in json.dumps(state)
    for r in (
        await client.post(url, headers=teacher, json={}),
        await client.post(f"{url}/reset-password", headers=teacher),
        await client.post(f"{url}/disable", headers=teacher),
        await client.post(f"{S}/{fam.second}/guardians/{fam.uncle}", headers=teacher),
    ):
        assert r.status_code == 403

    # a family with no child in the caller's branch does not exist for them
    only_b = await _family_in_branch(client, a, 0)
    other_branch = await _staff(owner_engine, a, "principal", a.branch_ids[1])
    for r in (
        await client.get(_login_url(only_b), headers=other_branch),
        await client.post(_login_url(only_b), headers=other_branch, json={}),
        await client.post(_login_url(only_b, "disable"), headers=other_branch),
    ):
        assert r.status_code == 404
    # one with a child in their branch: they may act, and see only that branch's child
    scoped = (await client.get(url, headers=other_branch)).json()
    assert [c["id"] for c in scoped["children"]] == [fam.second]
    # linking a child of another branch is refused
    r = await client.post(f"{S}/{fam.first}/guardians/{fam.uncle}", headers=other_branch)
    assert r.status_code == 404

    # other school, or a guardian of another family
    for r in (
        await client.get(url, headers=b.headers()),
        await client.post(url, headers=b.headers(), json={}),
        await client.post(f"{url}/reset-password", headers=b.headers()),
        await client.post(f"{S}/{fam.second}/guardians/{fam.uncle}", headers=b.headers()),
        await client.post(f"{S}/{fam.second}/guardians/{only_b}", headers=a.headers()),
    ):
        assert r.status_code == 404
    # usernames are per school
    other = await _family(client, b, "03333333333")
    assert (await _create(client, b, other.father)).json()["login"]["username"] == "03333333333"
    # staff are not parents
    for h in (a.headers(), teacher):
        assert (await client.get(f"{API}/parent/children", headers=h)).status_code == 403


async def _family_in_branch(client: httpx.AsyncClient, school: School, branch: int) -> str:
    r = await client.post(
        S,
        headers=school.headers(),
        json={
            "first_name": "Solo",
            "branch_id": str(school.branch_ids[branch]),
            "guardians": [{"first_name": "G", "relation": "mother"}],
        },
    )
    return str(r.json()["guardians"][0]["id"])


async def test_parent_gets_nothing_from_any_other_route(
    client: httpx.AsyncClient, schools: tuple[School, School]
) -> None:
    a, _ = schools
    fam = await _family(client, a, "03444444444")
    h, _pair = await _parent(client, a, fam.father)
    # public routes, the parent's own account, the parent portal
    open_paths = {
        f"{API}/tenant",
        f"{API}/parent/children",
        *(f"{API}/auth/{p}" for p in ("login", "refresh", "logout", "me", "change-password")),
        *(f"{API}/auth/{p}" for p in ("forgot-password", "reset-password")),
    }
    tried, wrong = 0, []
    for ctx in iter_route_contexts(app.routes):
        path = str(ctx.path or "")
        if not path.startswith(API) or path in open_paths:
            continue
        url = path
        while "{" in url:
            url = url[: url.index("{")] + str(uuid4()) + url[url.index("}") + 1 :]
        for method in ctx.methods or ():
            r = await client.request(method, url, headers=h, json={})
            tried += 1
            if r.status_code not in (401, 403, 404):
                wrong.append((method, path, r.status_code))
    assert wrong == [] and tried > 80


async def test_flag_or_module_off(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, b = schools
    fam = await _family(client, a, "03555555555")
    h, _pair = await _parent(client, a, fam.father)

    async def refused() -> None:
        for r in (
            await client.get(f"{API}/parent/children", headers=h),
            await client.get(_login_url(fam.father), headers=a.headers()),
            await client.post(_login_url(fam.uncle), headers=a.headers(), json={}),
            await client.post(f"{S}/{fam.second}/guardians/{fam.uncle}", headers=a.headers()),
        ):
            assert r.status_code == 403, r.text

    async def sql(statement: str) -> None:
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(text(statement))

    await sql("DELETE FROM feature_flag_tenants")
    await refused()
    fam_b = await _family(client, b, "03555555555")
    assert (await _create(client, b, fam_b.father)).status_code == 201  # b keeps it
    await sql(
        "INSERT INTO feature_flag_tenants (tenant_id, flag_key) VALUES"
        " (current_setting('app.tenant_id')::uuid, 'parent_portal')"
    )
    await sql("UPDATE tenant_modules SET enabled = false WHERE module_key = 'students'")
    await refused()


async def test_two_office_users_create_one_login(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _ = schools
    fam = await _family(client, a, "03666666666")
    office = await _staff(owner_engine, a, "principal")
    results = await asyncio.gather(
        client.post(_login_url(fam.father), headers=a.headers(), json={}),
        client.post(_login_url(fam.father), headers=office, json={}),
    )
    assert sorted(r.status_code for r in results) == [201, 409]
    # one number asked for two guardians at the same moment: one gets it, nobody breaks (without
    # a username the later one is given another, so both ask for it by name)
    fam2 = await _family(client, a, "03777777777")
    same = await asyncio.gather(
        *(_create(client, a, g, username="03777777777") for g in (fam2.father, fam2.uncle))
    )
    assert sorted(r.status_code for r in same) == [201, 409]
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        orphans = await conn.execute(
            text(
                "SELECT count(*) FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
                " AND r.key = 'parent' LEFT JOIN guardians g ON g.user_id = ur.user_id"
                " WHERE g.id IS NULL"
            )
        )
        assert orphans.scalar_one() == 0


async def test_new_logins_per_hour_are_limited(
    client: httpx.AsyncClient, schools: tuple[School, School], monkeypatch: pytest.MonkeyPatch
) -> None:
    a, _ = schools
    monkeypatch.setattr(parents, "PASSWORDS_PER_HOUR", 2)
    fam = await _family(client, a, "03888888888")
    assert (await _create(client, a, fam.father)).status_code == 201
    url = _login_url(fam.father, "reset-password")
    second = await client.post(url, headers=a.headers())
    assert second.status_code == 200
    for r in (await client.post(url, headers=a.headers()), await _create(client, a, fam.uncle)):
        assert r.status_code == 429
        assert TEST_PASSWORD not in r.text
    # the refused reset changed nothing
    temp = second.json()["temporary_password"]
    assert (await _sign_in(client, a, "03888888888", temp)).status_code == 200


async def test_password_needs_every_branch_of_the_children(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _ = schools
    fam = await _family(client, a, "03121212121")  # father: a child in each branch
    one = await _staff(owner_engine, a, "principal", a.branch_ids[1])
    zero = await _staff(owner_engine, a, "principal", a.branch_ids[0])
    refused = {"detail": parents.OTHER_BRANCH}

    async def state(h: dict[str, str], guardian: str) -> dict[str, object]:
        body: dict[str, object] = (await client.get(_login_url(guardian), headers=h)).json()
        return body

    for h in (one, zero):
        r = await client.post(_login_url(fam.father), headers=h, json={})
        assert (r.status_code, r.json()) == (403, refused)
        got = await state(h, fam.father)
        assert got["can_reset"] is False and got["suggested_username"] is None
        assert got["needs_head_office"] is True
        assert "head office" in r.json()["detail"]
    # the uncle's only child is in branch 0
    r = await client.post(_login_url(fam.uncle), headers=one, json={})
    assert r.status_code == 403
    assert (await state(zero, fam.uncle))["can_reset"] is True
    assert (await client.post(_login_url(fam.uncle), headers=zero, json={})).status_code == 201
    r = await client.post(_login_url(fam.uncle, "reset-password"), headers=zero)
    assert r.status_code == 200
    # linking him to the branch 1 sibling needs both branches
    link = f"{S}/{fam.second}/guardians/{fam.uncle}"
    assert (await client.post(link, headers=one)).json() == refused
    assert (await client.post(link, headers=a.headers())).status_code == 200
    r = await client.post(_login_url(fam.uncle, "reset-password"), headers=zero)
    assert r.status_code == 403

    h, _pair = await _parent(client, a, fam.father)
    for guardian_action in ("reset-password", "enable"):
        r = await client.post(_login_url(fam.father, guardian_action), headers=one)
        assert (r.status_code, r.json()) == (403, refused), guardian_action
    got = await state(one, fam.father)
    assert got["can_reset"] is False and got["manageable"] is True
    assert got["needs_head_office"] is True
    assert len(await _children(client, h)) == 2  # untouched
    off = await client.post(_login_url(fam.father, "disable"), headers=one)
    assert off.status_code == 200 and off.json()["state"] == "disabled"
    r = await client.post(_login_url(fam.father, "enable"), headers=one)
    assert r.status_code == 403
    r = await client.post(_login_url(fam.father, "enable"), headers=a.headers())
    assert r.json()["state"] == "active" and r.json()["can_reset"] is True
    assert r.json()["needs_head_office"] is False

    # a second guardian row of the same user (family split) counts too
    alone = await _family_in_branch(client, a, 0)
    assert (await state(zero, alone))["can_reset"] is True
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "UPDATE guardians SET user_id = (SELECT user_id FROM guardians WHERE id = :f)"
                " WHERE id = :g"
            ),
            {"f": fam.father, "g": alone},
        )
    r = await client.post(_login_url(alone, "reset-password"), headers=zero)
    assert (r.status_code, r.json()) == (403, refused)


async def test_unlink_and_the_has_login_warning(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, b = schools
    fam = await _family(client, a, "03131313131")

    async def has_login() -> tuple[bool, bool]:
        detail = (await client.get(f"{S}/{fam.first}", headers=a.headers())).json()
        found = (await client.get(f"{S}/families?q=Ali", headers=a.headers())).json()
        return detail["family"]["has_parent_login"], found[0]["has_parent_login"]

    assert await has_login() == (False, False)
    uncle, _pair = await _parent(client, a, fam.uncle)
    assert await has_login() == (True, True)

    url = f"{S}/{fam.first}/guardians/{fam.uncle}"
    teacher = await _staff(owner_engine, a, "teacher")
    one = await _staff(owner_engine, a, "principal", a.branch_ids[1])
    assert (await client.delete(url, headers=teacher)).status_code == 403
    assert (await client.delete(url, headers=one)).status_code == 404  # child of branch 0
    assert (await client.delete(url, headers=b.headers())).status_code == 404
    assert await _children(client, uncle) == [fam.first]
    done = await client.delete(url, headers=a.headers())
    assert done.status_code == 200
    assert [g["id"] for g in done.json()["guardians"]] == [fam.father]
    assert await _children(client, uncle) == []
    assert (await client.delete(url, headers=a.headers())).status_code == 404
    last = await client.delete(f"{S}/{fam.first}/guardians/{fam.father}", headers=a.headers())
    assert last.status_code == 409 and "guardian" in last.json()["detail"]

    # removing the primary one promotes another; the branch 1 manager may do it for their child
    assert (await client.post(url, headers=a.headers())).status_code == 200
    second = f"{S}/{fam.second}/guardians"
    assert (await client.post(f"{second}/{fam.uncle}", headers=a.headers())).status_code == 200
    swapped = await client.delete(f"{second}/{fam.father}", headers=one)
    assert swapped.status_code == 200, swapped.text
    assert [(g["id"], g["is_primary"]) for g in swapped.json()["guardians"]] == [(fam.uncle, True)]

    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        gone = await conn.execute(
            text(
                "SELECT count(*) FROM audit_log WHERE table_name = 'student_guardians'"
                " AND action = 'DELETE' AND actor_user_id IS NOT NULL"
            )
        )
        assert gone.scalar_one() == 2


async def test_parallel_resets_leave_other_schools_alone(
    client: httpx.AsyncClient, schools: tuple[School, School]
) -> None:
    a, b = schools
    fam = await _family(client, a, "03141414141")
    assert (await _create(client, a, fam.father)).status_code == 201
    url = _login_url(fam.father, "reset-password")

    async def other_school() -> float:
        await asyncio.sleep(0.05)
        start = time.perf_counter()
        assert (await client.get(S, headers=b.headers())).status_code == 200
        return time.perf_counter() - start

    other = asyncio.create_task(other_school())
    resets = await asyncio.gather(*(client.post(url, headers=a.headers()) for _ in range(30)))
    took = await other
    codes = [r.status_code for r in resets]
    assert set(codes) == {200, 429} and codes.count(200) == 3  # one office user's line
    assert took < 2
    assert parents.GATE.idle()


async def test_change_password_loses_against_an_office_reset(
    client: httpx.AsyncClient, schools: tuple[School, School], monkeypatch: pytest.MonkeyPatch
) -> None:
    a, _ = schools
    fam = await _family(client, a, "03151515151")
    h, _pair = await _parent(client, a, fam.father)
    temporary: list[str] = []

    async def reset_meanwhile(password: str) -> str:
        r = await client.post(_login_url(fam.father, "reset-password"), headers=a.headers())
        temporary.append(r.json()["temporary_password"])
        return await hash_password_async(password)

    monkeypatch.setattr("app.auth.hash_password_async", reset_meanwhile)
    lost = await client.post(
        f"{API}/auth/change-password",
        headers=h,
        json={"current_password": "my-own-new-password-7", "new_password": "another-password-88"},
    )
    assert lost.status_code == 401, lost.text
    assert (await _sign_in(client, a, "03151515151", temporary[0])).status_code == 200
