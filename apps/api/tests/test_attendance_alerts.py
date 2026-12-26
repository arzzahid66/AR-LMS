"""Attendance alerts to parents by Web Push (handoff m3-attendance-alerts), against a fake push
service on localhost. No real push service is ever called: the worker takes a test-only transport
that sends the (allow-listed) addresses to the fake; the allow-list itself is not loosened."""

import asyncio
import json
import logging
import os
import statistics
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import http_ece
import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core import push
from app.core.passwords import hash_password_async
from app.modules.attendance import alerts
from app.modules.attendance.alerts import deliver_all
from tests.conftest import TEST_PASSWORD, TEST_USER_ID, School, set_context
from tests.test_attendance_api import Room, Setup, _body, _h, _room, _setup, _user

pytestmark = pytest.mark.anyio

A = "/api/v1/attendance"
P = "/api/v1/parent/alerts"
FCM = "https://fcm.googleapis.com/fcm/send/"


@pytest.fixture(autouse=True)
def vapid_key(monkeypatch: pytest.MonkeyPatch) -> Any:
    private, public = _pair()
    set_keys(monkeypatch, public, private, "mailto:test@example.com")
    yield push.vapid()
    clear_keys()


def _pair() -> tuple[str, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    point = key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    return push.b64(key.private_numbers().private_value.to_bytes(32)), push.b64(point)


def clear_keys() -> None:
    push.vapid.cache_clear()
    push.public_key.cache_clear()


def set_keys(monkeypatch: pytest.MonkeyPatch, public: str, private: str, subject: str) -> None:
    monkeypatch.setenv("VAPID_PUBLIC_KEY", public)
    monkeypatch.setenv("VAPID_PRIVATE_KEY", private)
    monkeypatch.setenv("VAPID_SUBJECT", subject)
    clear_keys()


# ---- The fake push service ----


@dataclass
class Got:
    path: str
    headers: dict[str, str]
    body: bytes


@dataclass
class FakePush:
    port: int = 0
    got: list[Got] = field(default_factory=list)
    statuses: dict[str, int] = field(default_factory=dict)  # path -> status, default 201
    delay: float = 0.0
    on_request: Callable[[], Awaitable[None]] | None = None
    hang: set[str] = field(default_factory=set)  # paths that are never answered
    times: dict[str, list[float]] = field(default_factory=dict)  # path -> when asked

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        head = (await reader.readuntil(b"\r\n\r\n")).decode()
        lines = head.split("\r\n")
        path = lines[0].split(" ")[1]
        headers = {k.lower(): v.strip() for k, v in (x.split(":", 1) for x in lines[1:] if x)}
        body = await reader.readexactly(int(headers.get("content-length", "0")))
        self.got.append(Got(path, headers, body))
        self.times.setdefault(path, []).append(time.monotonic())
        if path in self.hang:
            await reader.read()  # until the sender gives up
            writer.close()
            return
        if self.on_request:
            hook, self.on_request = self.on_request, None
            await hook()
        if self.delay:
            await asyncio.sleep(self.delay)
        status = self.statuses.get(path, 201)
        writer.write(
            f"HTTP/1.1 {status} X\r\nLocation: http://127.0.0.1:1/x\r\n"
            "Content-Length: 0\r\nConnection: close\r\n\r\n".encode()
        )
        await writer.drain()
        writer.close()

    def transport(self) -> httpx.AsyncBaseTransport:
        port = self.port

        class ToFake(httpx.AsyncHTTPTransport):
            async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
                assert request.url.scheme == "https" and push.allowed_endpoint(str(request.url))
                request.url = request.url.copy_with(scheme="http", host="127.0.0.1", port=port)
                return await super().handle_async_request(request)

        return ToFake()


@pytest.fixture
async def fake() -> AsyncIterator[FakePush]:
    f = FakePush()
    server = await asyncio.start_server(f.handle, "127.0.0.1", 0)
    f.port = server.sockets[0].getsockname()[1]
    async with server:
        yield f


@dataclass
class Phone:
    """A browser's push subscription, able to decrypt what it receives."""

    key: ec.EllipticCurvePrivateKey
    auth: bytes
    endpoint: str

    @classmethod
    def new(cls) -> "Phone":
        return cls(ec.generate_private_key(ec.SECP256R1()), os.urandom(16), FCM + uuid4().hex)

    @property
    def path(self) -> str:
        return self.endpoint.removeprefix("https://fcm.googleapis.com")

    def body(self) -> dict[str, str]:
        point = self.key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        return {"endpoint": self.endpoint, "p256dh": push.b64(point), "auth": push.b64(self.auth)}

    def received(self, fake: FakePush) -> list[dict[str, Any]]:
        return [
            json.loads(
                http_ece.decrypt(
                    g.body, private_key=self.key, auth_secret=self.auth, version="aes128gcm"
                )
            )
            for g in fake.got
            if g.path == self.path
        ]

    def texts(self, fake: FakePush) -> list[str]:
        return [m["body"] for m in self.received(fake)]


# ---- The school ----


@dataclass
class Parent:
    h: dict[str, str]
    user_id: UUID
    phone: Phone
    username: str


@dataclass
class World:
    s: Setup
    owner: AsyncEngine
    client: httpx.AsyncClient

    @property
    def school(self) -> School:
        return self.s.school

    async def sql(self, sql: str, **params: object) -> list[Any]:
        async with self.owner.begin() as conn:
            await set_context(conn, self.school.id, TEST_USER_ID)
            result = await conn.execute(text(sql), params)
            return list(result.all()) if result.returns_rows else []

    async def student(self, enrollment: str) -> str:
        [row] = await self.sql("SELECT student_id FROM enrollments WHERE id = :e", e=enrollment)
        return str(row.student_id)

    async def parent(self, *enrollments: str, phone: bool = True) -> Parent:
        async with self.owner.begin() as conn:
            await set_context(conn, self.school.id, TEST_USER_ID)
            uid = await _user(conn, "parent")
            guardian = (
                await conn.execute(
                    text(
                        "INSERT INTO guardians (family_id, user_id, first_name, relation)"
                        " SELECT st.family_id, :u, 'Aslam', 'father' FROM enrollments e"
                        " JOIN students st ON st.id = e.student_id WHERE e.id = :e RETURNING id"
                    ),
                    {"u": uid, "e": enrollments[0]},
                )
            ).scalar_one()
            for e in enrollments:
                await conn.execute(
                    text(
                        "INSERT INTO student_guardians (student_id, guardian_id)"
                        " SELECT student_id, :g FROM enrollments WHERE id = :e"
                    ),
                    {"g": guardian, "e": e},
                )
            username = (
                await conn.execute(text("SELECT username FROM users WHERE id = :u"), {"u": uid})
            ).scalar_one()
        parent = Parent(_h(self.school, uid), uid, Phone.new(), username)
        if phone:
            await self.turn_on(parent, parent.phone)
        return parent

    async def turn_on(self, parent: Parent, phone: Phone) -> None:
        r = await self.client.put(f"{P}/phone", headers=parent.h, json=phone.body())
        assert r.status_code == 200, r.text
        assert phone.endpoint not in r.text

    async def save(self, *statuses: str, room: Room | None = None) -> None:
        room = room or self.s.mine
        r = await self.client.put(
            f"{A}/sections/{room.section}",
            headers=_h(self.school),
            json=_body(self.s.today, room, *statuses),
        )
        assert r.status_code == 200, r.text

    async def due(self) -> None:
        """The undo window (and any retry wait) has passed."""
        await self.sql("UPDATE attendance_alerts SET due_at = now() - interval '1 second'")

    async def rows(self) -> list[Any]:
        return await self.sql("SELECT * FROM attendance_alerts ORDER BY date, student_id, user_id")

    async def states(self) -> list[str]:
        return sorted(r.state for r in await self.rows())

    async def phones(self) -> int:
        return len(await self.sql("SELECT 1 AS x FROM push_subscriptions"))


@pytest.fixture
async def worlds(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> AsyncIterator[tuple[World, World]]:
    """Two identical schools with `parent_portal` and `attendance_alerts` on."""
    built = []
    for school in two_schools:
        built.append(World(await _setup(owner_engine, school), owner_engine, client))
    flags = ("parent_portal", "attendance_alerts")
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        rows = await conn.execute(
            text("SELECT key, stage FROM feature_flags WHERE key = ANY(:k)"), {"k": list(flags)}
        )
        before = {r.key: r.stage for r in rows}
        for key in flags:
            await conn.execute(
                text("UPDATE feature_flags SET stage = 'pilot' WHERE key = :k"), {"k": key}
            )
    for school in two_schools:
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            for key in flags:
                await conn.execute(
                    text("INSERT INTO feature_flag_tenants (tenant_id, flag_key) VALUES (:t, :k)"),
                    {"t": school.id, "k": key},
                )
    yield built[0], built[1]
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        for key, stage in before.items():
            await conn.execute(
                text("UPDATE feature_flags SET stage = :s WHERE key = :k"), {"s": stage, "k": key}
            )


async def run(engine: AsyncEngine, fake: FakePush) -> dict[str, int]:
    out = await deliver_all(engine, fake.transport())
    assert out["errors"] == 0, out
    return out


# ---- Tests ----


async def test_alert_correction_and_payload(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush, vapid_key: push.Vapid
) -> None:
    w, other = worlds
    one, two, three = w.s.mine.enrollments
    father = await w.parent(one, two)  # siblings
    mother = await w.parent(one)
    third = await w.parent(three)
    stranger = await other.parent(other.s.mine.enrollments[0])  # same names in another school

    await w.save("P", "A", "LV")
    assert len(await w.rows()) == 3  # two guardians of one, the sibling; leave: nothing
    assert (await run(app_engine, fake))["tried"] == 0  # inside the undo window
    await w.due()
    assert (await run(app_engine, fake))["sent"] == 3
    assert third.phone.received(fake) == [] and stranger.phone.received(fake) == []
    [m] = mother.phone.received(fake)
    child = await w.student(one)
    assert m["body"].startswith("Ali has reached school. Today's attendance is marked: Present")
    assert m == {
        "v": 1,
        "title": f"School {w.school.slug}",
        "body": m["body"],
        "icon": None,
        "url": f"/parent/attendance?child={child}",
        "tag": f"attendance-{child}-{w.s.today}",
        "date": str(w.s.today),
    }
    assert sorted(father.phone.texts(fake))[1].startswith("Ali is absent today (not in class")

    got = next(g for g in fake.got if g.path == mother.phone.path)
    assert got.headers["host"] == "fcm.googleapis.com"
    assert got.headers["content-encoding"] == "aes128gcm"
    assert 0 < int(got.headers["ttl"]) <= 86400 and len(got.headers["topic"]) == 32
    token, key = got.headers["authorization"].removeprefix("vapid ").split(", ")
    assert key == f"k={vapid_key.public_key}"
    claims = jwt.decode(
        token.removeprefix("t="),
        vapid_key.private_key.public_key(),
        algorithms=["ES256"],
        audience="https://fcm.googleapis.com",
    )
    assert claims["sub"] == "mailto:test@example.com"

    fake.got.clear()
    await w.save("P", "A", "LV")  # the same again
    await w.due()
    assert (await run(app_engine, fake))["tried"] == 0 and fake.got == []

    await w.save("A", "P", "LV")  # both changed after sending
    await w.due()
    await run(app_engine, fake)
    assert mother.phone.texts(fake) == ["Update: Ali is marked Absent."]
    assert sorted(father.phone.texts(fake)) == [
        "Update: Ali is marked Absent.",
        "Update: Ali is marked Present.",
    ]
    fake.got.clear()
    await w.save("LV", "P", "LV")
    await w.due()
    await run(app_engine, fake)
    assert mother.phone.texts(fake) == ["Update: Ali is marked On leave."]
    assert await w.states() == ["sent", "sent", "sent"]


async def test_undo_window(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush
) -> None:
    w, _ = worlds
    one = w.s.mine.enrollments[0]
    parent = await w.parent(one)
    await w.save("A", "P", "P")
    [row] = await w.rows()
    wait = row.due_at - row.created_at
    assert timedelta(minutes=4) < wait <= timedelta(minutes=5)  # the default
    await w.save("L", "P", "P")
    await w.save("HD", "P", "P")  # several fast corrections: only the last
    await w.due()
    await run(app_engine, fake)
    assert parent.phone.texts(fake) == ["Ali is marked half day today."]

    fake.got.clear()
    await w.save("A", "P", "P")
    await w.save("HD", "P", "P")  # back to what was sent, before the window ended
    await w.due()
    await run(app_engine, fake)
    assert fake.got == [] and await w.states() == ["sent"]

    admin = _h(w.school)
    r = await w.client.put(f"{A}/alerts/settings", headers=admin, json={"undo_minutes": 0})
    assert r.status_code == 200, r.text
    await w.save("A", "P", "P")
    await run(app_engine, fake)  # no wait
    assert parent.phone.texts(fake) == ["Update: Ali is marked Absent."]
    for bad in (-1, 31):
        r = await w.client.put(f"{A}/alerts/settings", headers=admin, json={"undo_minutes": bad})
        assert r.status_code == 422
    r = await w.client.put(f"{A}/alerts/settings", headers=w.s.teacher, json={"undo_minutes": 1})
    assert r.status_code == 403
    r = await w.client.get(f"{A}/alerts/settings", headers=w.s.teacher)
    assert r.json() == {"undo_minutes": 0}


async def test_mute_present_only(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush
) -> None:
    w, _ = worlds
    one, two, _three = w.s.mine.enrollments
    parent = await w.parent(one, two)
    r = await w.client.put(f"{P}/mute", headers=parent.h, json={"mute_present": True})
    assert r.status_code == 200, r.text
    me = (await w.client.get(P, headers=parent.h)).json()
    assert me["mute_present"] and me["phones"] == 1 and me["sending_configured"]

    await w.save("P", "L", "P")
    await w.due()
    await run(app_engine, fake)
    [late] = parent.phone.texts(fake)
    assert late.startswith("Ali reached school late today")
    assert await w.states() == ["sent", "skipped"]

    fake.got.clear()
    await w.save("A", "L", "P")  # nothing was told, so this is not a correction
    await w.due()
    await run(app_engine, fake)
    [absent] = parent.phone.texts(fake)
    assert absent.startswith("Ali is absent today")
    fake.got.clear()
    await w.save("P", "L", "P")  # correcting an absence is never muted
    await w.due()
    await run(app_engine, fake)
    assert parent.phone.texts(fake) == ["Update: Ali is marked Present."]


@pytest.mark.parametrize(
    ("change", "state"),
    [
        ("DELETE FROM student_guardians", "skipped"),
        ("UPDATE users SET status = 'disabled' WHERE id = :u", "skipped"),
        ("UPDATE users SET temp_password_expires_at = now() WHERE id = :u", "skipped"),
        ("UPDATE users SET token_version = token_version + 1 WHERE id = :u", "no_phone"),
        ("UPDATE tenant_modules SET enabled = false WHERE module_key = 'attendance'", "skipped"),
        ("DELETE FROM feature_flag_tenants WHERE flag_key = 'attendance_alerts'", "skipped"),
        ("DELETE FROM feature_flag_tenants WHERE flag_key = 'parent_portal'", "skipped"),
        ("UPDATE tenants SET status = 'suspended'", "skipped"),
    ],
)
async def test_checked_again_at_send_time(
    worlds: tuple[World, World],
    app_engine: AsyncEngine,
    fake: FakePush,
    change: str,
    state: str,
) -> None:
    w, _ = worlds
    parent = await w.parent(w.s.mine.enrollments[0])
    await w.save("A", "P", "P")
    await w.due()
    await w.sql(change, **({"u": parent.user_id} if ":u" in change else {}))
    await run(app_engine, fake)
    assert fake.got == [] and await w.states() == [state]


async def test_never_sent_after_its_day(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush
) -> None:
    """ "Today" is the school's: the same queued row is expired once the school's date moved on,
    whatever the server's clock says."""
    w, _ = worlds
    await w.parent(w.s.mine.enrollments[0])
    await w.save("A", "P", "P")
    await w.due()
    # as if the worker had been down until after the school's midnight
    await w.sql("UPDATE tenants SET timezone = 'Pacific/Kiritimati'")
    await w.sql(
        "UPDATE attendance_alerts SET date = (now() AT TIME ZONE 'Pacific/Kiritimati')::date - 1"
    )
    await run(app_engine, fake)
    assert fake.got == [] and await w.states() == ["expired"]


async def test_retries_and_dead_phones(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush
) -> None:
    w, _ = worlds
    one, two, three = w.s.mine.enrollments
    flaky, gone, odd = await w.parent(one), await w.parent(two), await w.parent(three)
    fake.statuses = {flaky.phone.path: 503, gone.phone.path: 410, odd.phone.path: 302}
    await w.save("A", "A", "A")
    await w.due()
    await run(app_engine, fake)
    assert len(fake.got) == 3  # the redirect was not followed
    by_user = {r.user_id: r for r in await w.rows()}
    row = by_user[flaky.user_id]
    assert (row.state, row.attempts, row.claim) == ("pending", 1, None)
    assert timedelta(seconds=30) < row.due_at - row.updated_at <= timedelta(minutes=1)
    assert by_user[gone.user_id].state == "no_phone"
    assert by_user[odd.user_id].state == "failed"
    assert await w.phones() == 2  # the 410 one is removed

    fake.got.clear()
    await run(app_engine, fake)  # not before the wait is over
    assert fake.got == []
    for attempt in range(2, alerts.MAX_ATTEMPTS + 1):
        await w.due()
        await run(app_engine, fake)
        row = next(r for r in await w.rows() if r.user_id == flaky.user_id)
        assert row.attempts == attempt
    assert row.state == "failed" and len(fake.got) == alerts.MAX_ATTEMPTS - 1
    await w.due()
    await run(app_engine, fake)
    assert len(fake.got) == alerts.MAX_ATTEMPTS - 1

    fake.statuses = {flaky.phone.path: 404}
    await w.save("P", "A", "A")  # a new status gets its own tries
    await w.due()
    await run(app_engine, fake)
    assert await w.phones() == 1


async def test_one_of_two_phones_is_enough(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush
) -> None:
    w, _ = worlds
    parent = await w.parent(w.s.mine.enrollments[0])
    second = Phone.new()
    await w.turn_on(parent, second)
    fake.statuses = {parent.phone.path: 500}
    await w.save("A", "P", "P")
    await w.due()
    await run(app_engine, fake)
    assert len(second.received(fake)) == 1 and await w.states() == ["sent"]
    assert await w.phones() == 2


async def test_unreachable_service_is_retried(
    worlds: tuple[World, World], app_engine: AsyncEngine
) -> None:
    w, _ = worlds
    await w.parent(w.s.mine.enrollments[0])
    await w.save("A", "P", "P")
    await w.due()

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"no route to {request.url}")

    out = await deliver_all(app_engine, httpx.MockTransport(refuse))
    assert out == {"tried": 1, "sent": 0, "errors": 0}
    assert await w.states() == ["pending"]


async def test_two_workers_send_once(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush
) -> None:
    w, _ = worlds
    parents = [await w.parent(e) for e in w.s.mine.enrollments]
    parents += [await w.parent(w.s.mine.enrollments[0])]
    fake.delay = 0.2
    await w.save("A", "A", "A")
    await w.due()
    a, b = await asyncio.gather(run(app_engine, fake), run(app_engine, fake))
    assert a["sent"] + b["sent"] == 4
    assert [len(p.phone.received(fake)) for p in parents] == [1, 1, 1, 1]


async def test_crash_between_send_and_mark(
    worlds: tuple[World, World],
    app_engine: AsyncEngine,
    fake: FakePush,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w, _ = worlds
    parent = await w.parent(w.s.mine.enrollments[0])
    await w.save("A", "P", "P")
    await w.due()

    async def die(*_: object) -> int:
        raise ConnectionError("killed")

    with monkeypatch.context() as m:
        m.setattr(alerts, "_record", die)
        assert (await deliver_all(app_engine, fake.transport()))["errors"] == 1
    await run(app_engine, fake)  # still leased: left alone
    assert len(fake.got) == 1
    await w.sql("UPDATE attendance_alerts SET claimed_until = now() - interval '1 second'")
    await run(app_engine, fake)
    first, again = fake.got  # the rare duplicate: same topic and tag, so one notification
    assert first.headers["topic"] == again.headers["topic"]
    assert len({m["tag"] for m in parent.phone.received(fake)}) == 1
    assert await w.states() == ["sent"]


async def test_change_while_sending(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush
) -> None:
    w, _ = worlds
    parent = await w.parent(w.s.mine.enrollments[0])
    await w.save("A", "P", "P")
    await w.due()

    async def correct() -> None:  # the teacher saves while the push is on its way
        await w.save("P", "P", "P")

    fake.on_request = correct
    await run(app_engine, fake)
    [row] = await w.rows()
    assert (row.status, row.sent_status, row.state) == ("P", "A", "pending")
    await w.due()
    await run(app_engine, fake)
    assert parent.phone.texts(fake)[1] == "Update: Ali is marked Present."
    assert await w.states() == ["sent"]


async def test_a_hanging_school_delays_nobody(
    worlds: tuple[World, World],
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    fake: FakePush,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """School 1's push addresses never answer; school 2's 60 alerts go out meanwhile."""
    stuck, fine = worlds
    rooms = []
    for w, size in ((stuck, 10), (fine, 60)):
        async with owner_engine.begin() as conn:
            await set_context(conn, w.school.id, TEST_USER_ID)
            rooms.append(await _room(conn, w.school.branch_ids[0], "Big", size))
    hanging = await stuck.parent(*rooms[0].enrollments)
    quick = await fine.parent(*rooms[1].enrollments)
    await stuck.save(*["A"] * 10, room=rooms[0])
    await fine.save(*["A"] * 60, room=rooms[1])
    await stuck.due()
    await fine.due()
    monkeypatch.setattr(push, "SEND_TIMEOUT", 8.0)
    fake.hang = {hanging.phone.path}
    started = time.monotonic()
    out = await run(app_engine, fake)
    taken = time.monotonic() - started
    arrived = fake.times[quick.phone.path]
    print(f"\n60 alerts beside a hanging school: {max(arrived) - started:.1f} s, run {taken:.1f} s")
    assert len(arrived) == 60 and max(arrived) - started < 7.0  # before the first one gave up
    assert out == {"tried": 70, "sent": 60, "errors": 0}
    assert await fine.states() == ["sent"] * 60 and await stuck.states() == ["pending"] * 10


async def test_a_run_is_bounded(
    worlds: tuple[World, World],
    app_engine: AsyncEngine,
    fake: FakePush,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w, _ = worlds
    parent = await w.parent(*w.s.mine.enrollments)
    await w.save("A", "A", "A")
    await w.due()
    monkeypatch.setattr(alerts, "RUN_SECONDS", 0.0)  # out of time: nothing is claimed
    assert (await run(app_engine, fake))["tried"] == 0
    monkeypatch.undo()
    clear_keys()
    private, public = _pair()
    set_keys(monkeypatch, public, private, "mailto:test@example.com")
    monkeypatch.setattr(alerts, "SEND_UNTIL", 0.0)  # claimed, but too late to send
    await run(app_engine, fake)
    assert fake.got == []
    assert [(r.state, r.attempts, r.claim) for r in await w.rows()] == [("pending", 0, None)] * 3
    monkeypatch.setattr(alerts, "SEND_UNTIL", 200.0)
    monkeypatch.setattr(alerts, "BATCH", 2)  # a school goes on to its next batch
    await run(app_engine, fake)
    assert len(parent.phone.received(fake)) == 3


async def test_a_phone_belongs_to_one_login(
    worlds: tuple[World, World], app_engine: AsyncEngine, owner_engine: AsyncEngine, fake: FakePush
) -> None:
    w, _ = worlds
    one, two, _three = w.s.mine.enrollments
    first, second = await w.parent(one), await w.parent(two)
    shared = first.phone
    await w.turn_on(second, shared)  # the next person turns alerts on: it moves
    await w.save("A", "A", "P")
    await w.due()
    await run(app_engine, fake)
    assert shared.texts(fake) and len(shared.texts(fake)) == 1
    assert (await w.client.get(P, headers=first.h)).json()["phones"] == 0

    # only the owner of a phone can turn it off; signing out with it stops it
    await w.client.post(f"{P}/phone/off", headers=first.h, json={"endpoint": shared.endpoint})
    assert await w.phones() == 2  # shared (second's) and second's own
    r = await w.client.post(
        "/api/v1/auth/logout", headers=second.h, json={"push_endpoint": shared.endpoint}
    )
    assert r.status_code == 204 and await w.phones() == 1
    r = await w.client.post(f"{P}/phone/off", headers=second.h, json=second.phone.body())
    assert r.status_code == 204 and await w.phones() == 0

    # signing in as someone else on a phone releases it, even if they never turn alerts on
    await w.turn_on(first, shared)
    password = await hash_password_async(TEST_PASSWORD)
    await w.sql("UPDATE users SET password_hash = :h", h=password)
    host = {"Host": w.school.host}

    async def login(username: str, secret: str) -> httpx.Response:
        return await w.client.post(
            "/api/v1/auth/login",
            headers=host,
            json={"username": username, "password": secret, "push_endpoint": shared.endpoint},
        )

    assert (await login(second.username, "wrong-password-1")).status_code == 401
    assert (await login(first.username, TEST_PASSWORD)).status_code == 200
    assert await w.phones() == 1  # a wrong password, or the same login, changes nothing
    signed_in = await login(second.username, TEST_PASSWORD)
    assert signed_in.status_code == 200 and await w.phones() == 0

    # a replayed refresh token (stolen session) drops the login's phones
    await w.turn_on(second, shared)
    token = {"refresh_token": signed_in.json()["refresh_token"]}
    for expected in (200, 401):
        r = await w.client.post("/api/v1/auth/refresh", headers=host, json=token)
        assert r.status_code == expected
    assert await w.phones() == 0

    # a password change ends alerts until the app turns them on again
    await w.turn_on(second, shared)
    r = await w.client.post(
        "/api/v1/auth/change-password",
        headers=second.h,
        json={"current_password": TEST_PASSWORD, "new_password": "another-long-pass-77"},
    )
    assert r.status_code == 200, r.text
    fresh = {**host, "Authorization": f"Bearer {r.json()['access_token']}"}
    assert (await w.client.get(P, headers=fresh)).json()["phones"] == 0
    r = await w.client.put(f"{P}/phone", headers=fresh, json=shared.body())
    assert r.json() == {"phones": 1}

    for _ in range(push.MAX_PHONES + 2):
        r = await w.client.put(f"{P}/phone", headers=fresh, json=Phone.new().body())
    assert r.json() == {"phones": push.MAX_PHONES}


def test_only_known_push_services() -> None:
    for good in (
        FCM + "abc:def-_",
        "https://updates.push.services.mozilla.com/wpush/v2/x",
        "https://web.push.apple.com/QO0",
        "https://wns2-par02p.notify.windows.com/w/?token=BQ%3d",
        "https://fcm.googleapis.com:443/x",
    ):
        assert push.allowed_endpoint(good), good
    for bad in (
        "",
        "http://fcm.googleapis.com/x",
        "https://localhost/x",
        "https://127.0.0.1/x",
        "https://[::1]/x",
        "https://169.254.169.254/latest/meta-data",
        "https://postgres:5432/",
        "https://evil.example/fcm.googleapis.com",
        "https://fcm.googleapis.com.evil.example/x",
        "https://evilfcm.googleapis.com/x",
        "https://push.apple.com/x",
        "https://evilpush.apple.com/x",
        "https://fcm.googleapis.com@127.0.0.1/x",
        "https://user:pw@fcm.googleapis.com/x",
        "https://127.0.0.1\\@fcm.googleapis.com/x",
        "https://127.0.0.1#@fcm.googleapis.com/x",
        "https://fcm.googleapis.com:8443/x",
        "https://fcm.googleapis.com./x",
        "https://fcm.googleapis.com /x",
        "https://fcm.googleapis.com\r\n.evil.example/x",
        "https://fcm.googleap\u0131s.com/x",
        "https://fcm.googleapis.com/" + "a" * 1000,
        "https://127.0.0.1%00.push.apple.com/x",
        "file:///etc/passwd",
    ):
        assert not push.allowed_endpoint(bad), bad


async def test_bad_subscriptions_never_called(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush
) -> None:
    w, _ = worlds
    parent = await w.parent(w.s.mine.enrollments[0])
    good = parent.phone.body()
    for body in (
        {**good, "endpoint": "https://127.0.0.1/x"},
        {**good, "p256dh": push.b64(b"\x04" + b"\x01" * 64)},  # not on the curve
        {**good, "auth": "c2hvcnQ"},
        {},
    ):
        r = await w.client.put(f"{P}/phone", headers=parent.h, json=body)
        assert r.status_code == 422 and good["auth"] not in r.text, (body, r.text)
    # even a row that got in some other way is not called
    await w.sql("UPDATE push_subscriptions SET endpoint = 'https://127.0.0.1:8001/x'")
    await w.save("A", "P", "P")
    await w.due()
    await run(app_engine, fake)
    assert fake.got == [] and await w.phones() == 0 and await w.states() == ["no_phone"]


async def test_nothing_secret_in_logs(
    worlds: tuple[World, World],
    app_engine: AsyncEngine,
    fake: FakePush,
    caplog: pytest.LogCaptureFixture,
    vapid_key: push.Vapid,
) -> None:
    w, _ = worlds
    one, two, _three = w.s.mine.enrollments
    ok, broken = await w.parent(one), await w.parent(two)
    fake.statuses = {broken.phone.path: 500}
    await w.save("A", "A", "P")
    await w.due()
    with caplog.at_level(logging.DEBUG):
        logging.getLogger("httpx").info("probe")  # silenced by level: not captured
        await run(app_engine, fake)
    logged = " ".join(r.getMessage() for r in caplog.records)
    secrets = [os.environ["VAPID_PRIVATE_KEY"], "vapid t="]
    for phone in (ok.phone, broken.phone):
        secrets += [phone.path.rsplit("/", 1)[1], phone.body()["p256dh"], phone.body()["auth"]]
    assert [s for s in secrets if s in logged] == []


async def test_not_configured(
    worlds: tuple[World, World],
    app_engine: AsyncEngine,
    fake: FakePush,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w, _ = worlds
    parent = await w.parent(w.s.mine.enrollments[0])
    for public, private, subject in (("", "", ""), ("not-a-key", "no", "mailto:a@example.com")):
        set_keys(monkeypatch, public, private, subject)
        assert push.vapid() is None and push.public_key() is None
        me = (await w.client.get(P, headers=parent.h)).json()
        assert (me["sending_configured"], me["public_key"]) == (False, None)
        r = await w.client.put(f"{P}/phone", headers=parent.h, json=Phone.new().body())
        assert r.status_code == 409
        await w.save("A", "P", "P")  # saving works
        await w.due()
        assert (await run(app_engine, fake))["tried"] == 0 and fake.got == []
        office = (await w.client.get(f"{A}/alerts", headers=_h(w.school))).json()
        assert not office["sending_configured"] and office["messages"]["waiting"] == 1


async def test_the_api_needs_the_public_key_only(
    worlds: tuple[World, World],
    app_engine: AsyncEngine,
    fake: FakePush,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w, _ = worlds
    private, public = _pair()
    set_keys(monkeypatch, public, "", "")  # the API container
    parent = await w.parent(w.s.mine.enrollments[0])  # turns a phone on
    me = (await w.client.get(P, headers=parent.h)).json()
    assert (me["sending_configured"], me["public_key"]) == (True, public)
    await w.save("A", "P", "P")
    await w.due()
    assert (await run(app_engine, fake))["tried"] == 0  # a worker without the private key
    set_keys(monkeypatch, _pair()[1], private, "mailto:a@example.com")  # not a pair
    assert push.vapid() is None
    set_keys(monkeypatch, "", private, "mailto:a@example.com")  # worker without the public key
    key = push.vapid()
    assert key is not None and key.public_key == public
    assert (await run(app_engine, fake))["sent"] == 1


def test_secrets_are_not_in_repr() -> None:
    phone = Phone.new().body()
    shown = repr(push.Phone(uuid4(), phone["endpoint"], phone["p256dh"], phone["auth"]))
    assert not any(value in shown for value in phone.values())


@pytest.mark.parametrize(
    ("clock", "status", "told", "expected"),
    [
        ("08:05", "P", None, "Present (8:05 AM)."),
        ("10:59", "L", None, "late today (10:59 AM)."),
        ("11:00", "P", None, "marked: Present."),
        ("15:30", "L", None, "late today."),
        ("08:05", "A", None, "if this is wrong."),
        ("08:05", "P", "A", "Update: Ali is marked Present."),
    ],
)
async def test_time_only_for_a_morning_arrival(
    worlds: tuple[World, World],
    app_engine: AsyncEngine,
    fake: FakePush,
    clock: str,
    status: str,
    told: str | None,
    expected: str,
) -> None:
    w, _ = worlds
    parent = await w.parent(w.s.mine.enrollments[0])
    await w.save(status, "P", "P")
    await w.sql(
        "UPDATE student_attendance SET marked_at = ((now() AT TIME ZONE 'Asia/Karachi')::date"
        " + CAST(:t AS text)::time) AT TIME ZONE 'Asia/Karachi'",
        t=clock,
    )
    if told:
        await w.sql("UPDATE attendance_alerts SET sent_status = :s", s=told)
    await w.due()
    await run(app_engine, fake)
    [body] = parent.phone.texts(fake)
    assert body.endswith(expected), body


async def test_old_rows_are_removed(
    worlds: tuple[World, World], app_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    for w in worlds:
        await w.parent(*w.s.mine.enrollments)
        await w.save("A", "A", "A")
        for age in (91, 400, 90):
            await w.sql(
                "INSERT INTO attendance_alerts (student_id, date, user_id, status, due_at)"
                " SELECT student_id, date - CAST(:age AS int), user_id, status, due_at"
                " FROM attendance_alerts WHERE date = :today",
                age=age,
                today=w.s.today,
            )
    monkeypatch.setattr(alerts, "PURGE_BATCH", 2)
    assert await alerts.purge_old(app_engine) == 12
    for w in worlds:
        assert sorted({(w.s.today - r.date).days for r in await w.rows()}) == [0, 90]


async def test_repeats_write_nothing(worlds: tuple[World, World]) -> None:
    w, _ = worlds
    parent = await w.parent(w.s.mine.enrollments[0])

    async def written() -> tuple[int, Any]:
        [log] = await w.sql("SELECT count(*) AS n FROM audit_log WHERE table_name = 'users'")
        [phone] = await w.sql("SELECT xmin::text AS v FROM push_subscriptions")
        return log.n, phone.v

    before = await written()
    for _ in range(3):
        r = await w.client.put(f"{P}/mute", headers=parent.h, json={"mute_present": False})
        assert r.status_code == 200
        await w.turn_on(parent, parent.phone)
    assert await written() == before
    await w.client.put(f"{P}/mute", headers=parent.h, json={"mute_present": True})
    assert (await written())[0] == before[0] + 1


async def test_malformed_endpoint_is_never_a_500(worlds: tuple[World, World]) -> None:
    w, _ = worlds
    parent = await w.parent(w.s.mine.enrollments[0])
    bad = "https://fcm.googleapis.com/\\ud800"  # a lone surrogate, as JSON allows it
    password = await hash_password_async(TEST_PASSWORD)
    await w.sql("UPDATE users SET password_hash = :h", h=password)
    for method, url, body, headers, expected in (
        ("POST", "/api/v1/auth/login", {"push_endpoint": "E"}, {"Host": w.school.host}, 200),
        ("POST", "/api/v1/auth/logout", {"push_endpoint": "E"}, parent.h, 204),
        ("POST", f"{P}/phone/off", {"endpoint": "E"}, parent.h, 204),
        ("PUT", f"{P}/phone", {"endpoint": "E", "p256dh": "E", "auth": "E"}, parent.h, 422),
    ):
        if url.endswith("login"):
            body = {**body, "username": parent.username, "password": TEST_PASSWORD}
        r = await w.client.request(
            method,
            url,
            headers={**headers, "Content-Type": "application/json"},
            content=json.dumps(body).replace('"E"', f'"{bad}"'),
        )
        assert r.status_code == expected, (url, r.status_code, r.text)
    assert await w.phones() == 1


async def test_flag_off(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush
) -> None:
    w, on = worlds
    parent = await w.parent(w.s.mine.enrollments[0])
    await w.sql("DELETE FROM feature_flag_tenants WHERE flag_key = 'attendance_alerts'")
    await w.save("A", "P", "P")
    assert await w.rows() == []
    for method, url, h in (
        ("GET", P, parent.h),
        ("PUT", f"{P}/phone", parent.h),
        ("POST", f"{P}/phone/off", parent.h),
        ("PUT", f"{P}/mute", parent.h),
        ("GET", f"{A}/alerts", _h(w.school)),
        ("GET", f"{A}/alerts/settings", _h(w.school)),
        ("PUT", f"{A}/alerts/settings", _h(w.school)),
    ):
        r = await w.client.request(method, url, headers=h, json={})
        assert r.status_code == 403, (method, url, r.text)
    assert (await on.client.get(f"{A}/alerts", headers=_h(on.school))).status_code == 200


async def test_past_days_tell_nobody(
    worlds: tuple[World, World], owner_engine: AsyncEngine
) -> None:
    w, _ = worlds
    await w.parent(w.s.mine.enrollments[0])
    yesterday = w.s.today - timedelta(days=1)
    r = await w.client.put(
        f"{A}/sections/{w.s.mine.section}",
        headers=_h(w.school),
        json=_body(yesterday, w.s.mine, "A", "A", "A"),
    )
    assert r.status_code == 200, r.text
    assert await w.rows() == []


async def test_office_summary(
    worlds: tuple[World, World], app_engine: AsyncEngine, owner_engine: AsyncEngine, fake: FakePush
) -> None:
    w, other = worlds
    one, two, three = w.s.mine.enrollments
    failing = await w.parent(one)
    await w.parent(two, phone=False)  # no phone; the third child has no login at all
    far = w.s.far
    await w.parent(far.enrollments[0])
    fake.statuses = {failing.phone.path: 400}
    await w.save("A", "A", "P")
    await w.save("A", room=far)
    await w.save("P", room=w.s.other)
    await other.save("A", "A", "A")
    office = _h(w.school)
    before = (await w.client.get(f"{A}/alerts", headers=office)).json()
    assert before["messages"] == {"waiting": 3, "sent": 0, "failed": 0, "expired": 0}
    await w.due()
    await run(app_engine, fake)

    r = await w.client.get(f"{A}/alerts", headers=office)
    assert r.status_code == 200, r.text
    day = r.json()
    assert day["messages"] == {"waiting": 0, "sent": 1, "failed": 1, "expired": 0}
    assert (day["children_failed"], day["children_no_login"], day["children_no_phone"]) == (1, 2, 1)
    assert day["total"] == 4
    assert [i["problem"] for i in day["items"]] == ["failed", "no_login", "no_login", "no_phone"]
    assert failing.phone.endpoint not in r.text and "p256dh" not in r.text
    page = (
        await w.client.get(f"{A}/alerts", headers=office, params={"page": 2, "page_size": 3})
    ).json()
    assert (page["total"], len(page["items"])) == (4, 1)

    # the class teacher sees their own section only, like the sheets
    mine = (await w.client.get(f"{A}/alerts", headers=w.s.teacher)).json()
    assert mine["messages"] == {"waiting": 0, "sent": 0, "failed": 1, "expired": 0}
    assert (mine["total"], mine["children_no_login"], mine["children_no_phone"]) == (3, 1, 1)
    assert {i["class_name"] for i in mine["items"]} == {"G1"}
    async with owner_engine.begin() as conn:
        await set_context(conn, w.school.id, TEST_USER_ID)
        office_two = _h(w.school, await _user(conn, "principal", w.school.branch_ids[1]))
        no_class = _h(w.school, await _user(conn, "teacher"))
    there = (await w.client.get(f"{A}/alerts", headers=office_two)).json()
    assert there["messages"] == {"waiting": 0, "sent": 1, "failed": 0, "expired": 0}
    assert there["total"] == 0
    nothing = (await w.client.get(f"{A}/alerts", headers=no_class)).json()
    assert nothing["total"] == 0 and set(nothing["messages"].values()) == {0}

    yesterday = str(w.s.today - timedelta(days=1))
    past = (await w.client.get(f"{A}/alerts", headers=office, params={"date": yesterday})).json()
    assert past["total"] == 0 and past["messages"]["sent"] == 0
    for h in (failing.h, {**office, "Host": other.school.host}):
        assert (await w.client.get(f"{A}/alerts", headers=h)).status_code in (401, 403)


async def test_save_time_with_and_without_alerts(
    worlds: tuple[World, World], owner_engine: AsyncEngine
) -> None:
    """A class of 60, two guardians with logins each."""
    w, _ = worlds
    async with owner_engine.begin() as conn:
        await set_context(conn, w.school.id, TEST_USER_ID)
        room = await _room(conn, w.school.branch_ids[0], "Big", 60)
        for _n in range(2):
            uid = await _user(conn, "parent")
            guardian = (
                await conn.execute(
                    text(
                        "INSERT INTO guardians (family_id, user_id, first_name, relation)"
                        " SELECT id, :u, 'G', 'father' FROM families WHERE family_no = 'F-Big'"
                        " RETURNING id"
                    ),
                    {"u": uid},
                )
            ).scalar_one()
            await conn.execute(
                text(
                    "INSERT INTO student_guardians (student_id, guardian_id)"
                    " SELECT student_id, :g FROM enrollments WHERE section_id = :s"
                ),
                {"g": guardian, "s": room.section},
            )

    async def timed(status: str) -> float:
        start = time.perf_counter()
        await w.save(*[status] * 60, room=room)
        return time.perf_counter() - start

    with_alerts = [await timed("P" if i % 2 == 0 else "A") for i in range(10)]
    assert len(await w.rows()) == 120
    await w.sql("DELETE FROM feature_flag_tenants WHERE flag_key = 'attendance_alerts'")
    without = [await timed("P" if i % 2 == 0 else "A") for i in range(10)]
    a, b = statistics.median(with_alerts), statistics.median(without)
    print(f"\nsave 60 students, median: alerts on {a * 1000:.0f} ms, off {b * 1000:.0f} ms")
    assert a - b < 0.5


async def test_section_change_same_day(
    worlds: tuple[World, World], app_engine: AsyncEngine, fake: FakePush
) -> None:
    """The mark stays with its section: one alert per child and day, corrected from there."""
    w, _ = worlds
    one = w.s.mine.enrollments[0]
    parent = await w.parent(one)
    await w.save("A", "P", "P")
    await w.due()
    await run(app_engine, fake)
    await w.sql(
        "UPDATE enrollments SET section_id = :s, roll_no = 9 WHERE id = :e",
        s=w.s.other.section,
        e=one,
    )
    await w.save("P", room=w.s.other)  # does not list the child already marked today
    await w.save("L", "P", "P")  # the old section corrects its own mark
    assert len(await w.rows()) == 1
    await w.due()
    await run(app_engine, fake)
    assert parent.phone.texts(fake)[1] == "Update: Ali is marked Late."
