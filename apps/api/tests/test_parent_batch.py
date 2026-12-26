"""Parent logins for a class section, and expiry of temporary passwords (handoff
m2-class-parent-logins)."""

import asyncio
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.auth import EXPIRED_PASSWORD, INVALID_LOGIN
from app.core.gate import Gate
from app.core.rbac import grant_role
from app.modules.students import parents
from tests import test_parent_logins as base
from tests.conftest import TEST_USER_ID, School, set_context

API = base.API
S = base.S
BATCH = f"{S}/parent-logins"
pytestmark = pytest.mark.anyio
schools = base.schools


@dataclass
class Class:
    section: str
    other_section: str  # in branch 1
    aslam: str  # two children in the section
    bilal: str  # same phone as Aslam
    careem: str  # one child in the section, one in branch 1


async def _section(owner: AsyncEngine, school: School, branch: int, name: str) -> str:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        cls = (
            await conn.execute(
                text("INSERT INTO classes (branch_id, name) VALUES (:b, :n) RETURNING id"),
                {"b": school.branch_ids[branch], "n": name},
            )
        ).scalar_one()
        section = (
            await conn.execute(
                text("INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id"),
                {"c": cls},
            )
        ).scalar_one()
    return str(section)


async def _child(
    client: httpx.AsyncClient, school: School, section: str, name: str, **family: Any
) -> tuple[str, str]:
    """(primary guardian id, family id)"""
    r = await client.post(
        S, headers=school.headers(), json={"first_name": name, "section_id": section, **family}
    )
    assert r.status_code == 201, r.text
    body = r.json()
    primary = next(g for g in body["guardians"] if g["is_primary"])
    return primary["id"], body["family"]["id"]


def _guardian(name: str, phone: str) -> dict[str, Any]:
    return {"guardians": [{"first_name": name, "relation": "father", "phone": phone}]}


async def _class(client: httpx.AsyncClient, owner: AsyncEngine, school: School) -> Class:
    one = await _section(owner, school, 0, "Grade 1")
    two = await _section(owner, school, 1, "Grade 2")
    aslam, family = await _child(client, school, one, "Ali", **_guardian("Aslam", "03001112223"))
    await _child(client, school, one, "Amna", family_id=family)
    bilal, _ = await _child(client, school, one, "Babar", **_guardian("Bilal", "03001112223"))
    careem, family = await _child(client, school, one, "Danish", **_guardian("Careem", "031"))
    await _child(client, school, two, "Dua", family_id=family)
    return Class(one, two, aslam, bilal, careem)


async def _rows(
    client: httpx.AsyncClient, h: dict[str, str], section: str
) -> dict[str, dict[str, Any]]:
    r = await client.get(f"{BATCH}?section_id={section}", headers=h)
    assert r.status_code == 200, r.text
    return {row["guardian_id"]: row for row in r.json()["rows"]}


async def _make(
    client: httpx.AsyncClient,
    h: dict[str, str],
    section: str,
    *guardians: str | tuple[str, str | None],
) -> httpx.Response:
    wanted = [(g, None) if isinstance(g, str) else g for g in guardians]
    return await client.post(
        BATCH,
        headers=h,
        json={
            "section_id": section,
            "guardians": [{"guardian_id": g, "seen_valid_until": seen} for g, seen in wanted],
        },
    )


def _results(response: httpx.Response) -> list[tuple[str, str | None]]:
    assert response.status_code == 200, response.text
    return [(x["outcome"], x["reason"]) for x in response.json()]


async def _sql(owner: AsyncEngine, school: School, statement: str, **params: Any) -> Any:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        result = await conn.execute(text(statement), params)
        return result.scalar_one() if result.returns_rows else None


async def _user_of(owner: AsyncEngine, school: School, guardian: str) -> UUID | None:
    user: UUID | None = await _sql(
        owner, school, "SELECT user_id FROM guardians WHERE id = :g", g=guardian
    )
    return user


async def test_list_and_batch_for_a_section(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, b = schools
    k = await _class(client, owner_engine, a)
    h = a.headers()
    listed = await client.get(f"{BATCH}?section_id={k.section}", headers=h)
    assert listed.headers["cache-control"] == "no-store"
    body = listed.json()
    assert (body["class_name"], body["section_name"]) == ("Grade 1", "A")
    assert body["counts"] == {
        "none": 3,
        "never_signed_in": 0,
        "active": 0,
        "disabled": 0,
        "blocked": 0,
    }
    rows = await _rows(client, h, k.section)
    assert [c["first_name"] for c in rows[k.aslam]["children"]] == ["Ali", "Amna"]
    assert rows[k.aslam]["username"] is None and rows[k.aslam]["valid_until"] is None

    made = await _make(client, h, k.section, k.aslam, k.bilal)
    assert made.headers["cache-control"] == "no-store"
    assert _results(made) == [("issued", None)] * 2
    first, second = made.json()
    assert first["username"] == "03001112223" and second["username"].startswith("fam-")
    days = datetime.fromisoformat(first["valid_until"]) - datetime.now(UTC)
    assert timedelta(days=13, hours=23) < days <= timedelta(days=14)
    for one in (first, second):
        signed = await base._sign_in(client, a, one["username"], one["temporary_password"])
        assert signed.json()["must_change_password"] is True
    rows = await _rows(client, h, k.section)
    # signed in once, password not changed yet: no longer "never used"
    assert [rows[g]["status"] for g in (k.aslam, k.bilal)] == ["active", "active"]

    # a lost slip: only while the password was never used, and only what the screen saw
    made = await _make(client, h, k.section, k.careem)
    old = made.json()[0]
    assert _results(await _make(client, h, k.section, k.careem)) == [("skipped", "changed")]
    row = (await _rows(client, h, k.section))[k.careem]
    assert row["status"] == "never_signed_in" and row["valid_until"] == old["valid_until"]
    again = await _make(client, h, k.section, (k.careem, row["valid_until"]))
    assert _results(again) == [("issued", None)]
    assert again.json()[0]["username"] == old["username"]
    r = await base._sign_in(client, a, old["username"], old["temporary_password"])
    assert r.status_code == 401
    new = again.json()[0]["temporary_password"]
    assert (await base._sign_in(client, a, old["username"], new)).status_code == 200

    # active, disabled, other roles: never touched
    assert (await client.post(base._login_url(k.bilal, "disable"), headers=h)).status_code == 200
    user = await _user_of(owner_engine, a, k.careem)
    assert user
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await grant_role(conn, user, "teacher")
    theirs = await _class(client, owner_engine, b)
    skipped = await _make(client, h, k.section, k.aslam, k.bilal, k.careem, theirs.aslam)
    assert _results(skipped) == [
        ("skipped", "active"),
        ("skipped", "disabled"),
        ("skipped", "other_roles"),
        ("skipped", "not_in_section"),
    ]
    assert all(x["temporary_password"] is None for x in skipped.json())
    rows = await _rows(client, h, k.section)
    assert rows[k.careem]["blocked_reason"] == "other_roles"
    # that account is staff's now: its sign-in name is not handed out
    assert rows[k.careem]["username"] is None and rows[k.careem]["valid_until"] is None
    one = (await client.get(base._login_url(k.careem), headers=h)).json()
    assert one["username"] is None and one["manageable"] is False and one["state"] == "active"
    assert _results(await _make(client, h, k.other_section, k.aslam)) == [
        ("skipped", "not_in_section")
    ]


async def test_batch_permissions_branches_flag_and_size(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, b = schools
    k = await _class(client, owner_engine, a)
    teacher = await base._staff(owner_engine, a, "teacher")
    zero = await base._staff(owner_engine, a, "principal", a.branch_ids[0])
    one = await base._staff(owner_engine, a, "principal", a.branch_ids[1])
    for h, code in ((teacher, 403), (one, 404), (b.headers(), 404)):
        assert (await client.get(f"{BATCH}?section_id={k.section}", headers=h)).status_code == code
        assert (await _make(client, h, k.section, k.aslam)).status_code == code

    rows = await _rows(client, zero, k.section)
    assert (rows[k.careem]["status"], rows[k.careem]["blocked_reason"]) == (
        "blocked",
        "other_branch",
    )
    made = await _make(client, zero, k.section, k.careem, k.aslam)
    assert _results(made) == [("skipped", "other_branch"), ("issued", None)]
    assert await _user_of(owner_engine, a, k.careem) is None
    assert (await _rows(client, a.headers(), k.section))[k.careem]["status"] == "none"

    assert (await _make(client, a.headers(), k.section)).status_code == 422
    assert (await _make(client, a.headers(), k.section, *[k.bilal] * 11)).status_code == 422
    assert await _user_of(owner_engine, a, k.bilal) is None

    await _sql(owner_engine, a, "DELETE FROM feature_flag_tenants")
    r = await client.get(f"{BATCH}?section_id={k.section}", headers=a.headers())
    assert r.status_code == 403
    assert (await _make(client, a.headers(), k.section, k.bilal)).status_code == 403


async def test_two_people_run_the_same_section(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _ = schools
    k = await _class(client, owner_engine, a)
    office = await base._staff(owner_engine, a, "principal")
    runs = await asyncio.gather(
        _make(client, a.headers(), k.section, k.aslam, k.bilal),
        _make(client, office, k.section, k.bilal, k.aslam),
    )
    results = [x for run in runs for x in run.json()]
    assert sorted(x["outcome"] for x in results) == ["issued", "issued", "skipped", "skipped"]
    assert {x["reason"] for x in results if x["outcome"] == "skipped"} == {"changed"}
    for x in results:  # every password that was shown works
        if x["temporary_password"]:
            r = await base._sign_in(client, a, x["username"], x["temporary_password"])
            assert r.status_code == 200
    # the batch against the single create of the same guardian
    batch, single = await asyncio.gather(
        _make(client, a.headers(), k.section, k.careem),
        client.post(base._login_url(k.careem), headers=office, json={}),
    )
    assert (batch.json()[0]["outcome"] == "issued") != (single.status_code == 201)


async def test_temporary_password_expires(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _ = schools
    k = await _class(client, owner_engine, a)
    made = await client.post(base._login_url(k.aslam), headers=a.headers(), json={})
    assert made.json()["valid_until"]
    username, temp = made.json()["login"]["username"], made.json()["temporary_password"]
    tokens = (await base._sign_in(client, a, username, temp)).json()
    h = {"Host": a.host, "Authorization": f"Bearer {tokens['access_token']}"}
    user = await _user_of(owner_engine, a, k.aslam)
    expire = "UPDATE users SET temp_password_expires_at = now() - interval '1 minute' WHERE id = :u"
    await _sql(owner_engine, a, expire, u=user)

    right = await base._sign_in(client, a, username, temp)
    assert (right.status_code, right.json()) == (403, {"detail": EXPIRED_PASSWORD})
    wrong = await base._sign_in(client, a, username, "wrong-password-1")
    assert (wrong.status_code, wrong.json()) == (401, {"detail": INVALID_LOGIN})
    # the session opened before it ran out is over too
    assert (await client.get(f"{API}/auth/me", headers=h)).status_code == 401
    change = {"current_password": temp, "new_password": "my-own-new-password-7"}
    r = await client.post(f"{API}/auth/change-password", headers=h, json=change)
    assert r.status_code == 401
    r = await client.post(
        f"{API}/auth/refresh",
        headers={"Host": a.host},
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert r.status_code == 401
    # "never used" again: the batch can print a new slip although they signed in before
    row = (await _rows(client, a.headers(), k.section))[k.aslam]
    assert row["status"] == "never_signed_in"
    new = await _make(client, a.headers(), k.section, (k.aslam, row["valid_until"]))
    temp = new.json()[0]["temporary_password"]
    tokens = (await base._sign_in(client, a, username, temp)).json()
    h = {"Host": a.host, "Authorization": f"Bearer {tokens['access_token']}"}
    change["current_password"] = temp
    pair = (await client.post(f"{API}/auth/change-password", headers=h, json=change)).json()
    assert pair["access_token"]
    left = await _sql(
        owner_engine, a, "SELECT temp_password_expires_at FROM users WHERE id = :u", u=user
    )
    assert left is None
    assert (await base._sign_in(client, a, username, "my-own-new-password-7")).status_code == 200


async def test_batch_limit_writes_nothing(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, _ = schools
    k = await _class(client, owner_engine, a)
    monkeypatch.setattr(parents, "BATCH_PASSWORDS_PER_HOUR", 2)
    r = await _make(client, a.headers(), k.section, k.aslam, k.bilal, k.careem)
    assert r.status_code == 429 and "temporary_password" not in r.text
    assert await _user_of(owner_engine, a, k.aslam) is None
    assert (
        _results(await _make(client, a.headers(), k.section, k.aslam, k.bilal))
        == [("issued", None)] * 2
    )
    assert (await _make(client, a.headers(), k.section, k.careem)).status_code == 429


async def test_refused_callers_never_take_a_turn_or_cost_a_hash(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, b = schools
    k = await _class(client, owner_engine, a)
    parent = await base._staff(owner_engine, a, "parent")
    teacher = await base._staff(owner_engine, a, "teacher")

    def never(*args: object) -> None:
        raise AssertionError("a refused caller reached the password work")

    monkeypatch.setattr(parents, "hash_password_async", never)
    monkeypatch.setattr(parents.GATE, "arrive", never)

    async def refused(h: dict[str, str], code: int) -> None:
        for r in (
            await _make(client, h, k.section, k.aslam),
            await client.post(base._login_url(k.aslam), headers=h, json={}),
            await client.post(base._login_url(k.aslam, "reset-password"), headers=h),
        ):
            assert r.status_code == code, r.text

    await refused(parent, 403)
    await refused(teacher, 403)
    await refused({**a.headers(), "Host": b.host}, 401)
    await _sql(owner_engine, a, "DELETE FROM feature_flag_tenants")
    await refused(a.headers(), 403)


async def test_one_school_holds_only_one_of_the_turns() -> None:
    gate = Gate(running=2, per_user=3, per_school=1, wait=5)
    release = asyncio.Event()
    started: list[str] = []

    async def use(school: str, user: str) -> None:
        async with gate.arrive((school, user)) as turn, gate.turn(turn):
            started.append(user)
            await release.wait()

    tasks = [asyncio.create_task(use("a", "a1")), asyncio.create_task(use("a", "a2"))]
    await asyncio.sleep(0)
    tasks.append(asyncio.create_task(use("b", "b1")))
    await asyncio.sleep(0.01)
    assert started == ["a1", "b1"]
    release.set()
    await asyncio.gather(*tasks)
    assert started == ["a1", "b1", "a2"] and gate.idle()


async def test_a_batch_waiting_behind_another_says_so(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _ = schools
    k = await _class(client, owner_engine, a)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
            {"k": f"parent_logins:{a.id}"},
        )
        r = await _make(client, a.headers(), k.section, k.aslam)
    assert (r.status_code, r.json()) == (503, {"detail": parents.BATCH_WAITING})
    assert r.headers["retry-after"] == "5"
    assert await _user_of(owner_engine, a, k.aslam) is None


async def test_batches_leave_other_schools_alone(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, b = schools
    k = await _class(client, owner_engine, a)
    offices = [a.headers()] + [await base._staff(owner_engine, a, "principal") for _ in range(3)]

    async def other_school() -> float:
        await asyncio.sleep(0.05)
        start = time.perf_counter()
        assert (await client.get(S, headers=b.headers())).status_code == 200
        return time.perf_counter() - start

    other = asyncio.create_task(other_school())
    runs = await asyncio.gather(
        *(_make(client, h, k.section, k.aslam, k.bilal, k.careem) for h in offices)
    )
    assert await other < 2
    assert {r.status_code for r in runs} <= {200, 503}
    assert sum(x["outcome"] == "issued" for r in runs for x in r.json()) == 3
    assert parents.GATE.idle()
