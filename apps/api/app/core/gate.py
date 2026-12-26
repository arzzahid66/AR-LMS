"""Turns for heavy requests, taken BEFORE any database work.

A request that waits (for a worker thread, a row lock, a user's lock) while it holds a pooled
database connection starves every school. Here it waits with none: one heavy request at a time
per user and `running` at once in the process, the rest queue. THE LIMITS ARE PER PROCESS: with
N API processes there are N times as many.
"""

import asyncio
from collections.abc import AsyncIterator, Hashable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from weakref import WeakKeyDictionary

from fastapi import HTTPException

TOO_MANY = "too many import requests at once: wait for the others to finish"
BUSY = "the import is busy: try again in a moment"


@dataclass
class _User:
    school: Hashable = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    requests: int = 0  # arriving, waiting or running


@dataclass
class _State:
    slots: asyncio.Semaphore
    users: dict[Hashable, _User] = field(default_factory=dict)
    schools: dict[Hashable, asyncio.Semaphore] = field(default_factory=dict)


class Gate:
    def __init__(
        self,
        running: int = 2,
        per_user: int = 8,
        wait: float = 30,
        too_many: str = TOO_MANY,
        busy: str = BUSY,
        per_school: int | None = None,
    ) -> None:
        """With `per_school`, keys are (school, user) and one school runs at most that many of
        the `running` turns."""
        self.running, self.per_user, self.wait = running, per_user, wait
        self.per_school = per_school
        self.too_many, self.busy = too_many, busy
        # asyncio primitives belong to one event loop (tests run many)
        self._states: WeakKeyDictionary[asyncio.AbstractEventLoop, _State] = WeakKeyDictionary()

    def _state(self) -> _State:
        loop = asyncio.get_running_loop()
        if loop not in self._states:
            self._states[loop] = _State(asyncio.Semaphore(self.running))
        return self._states[loop]

    def idle(self) -> bool:
        state = self._state()
        return not state.users and state.slots._value == self.running

    @asynccontextmanager
    async def arrive(self, key: Hashable) -> AsyncIterator[_User]:
        """Count a user's request; 429 when they already have `per_user` under way."""
        users = self._state().users
        user = users.setdefault(key, _User())
        if self.per_school and isinstance(key, tuple):
            user.school = key[0]
        if user.requests >= self.per_user:
            raise HTTPException(status_code=429, detail=self.too_many, headers={"Retry-After": "5"})
        user.requests += 1
        try:
            yield user
        finally:
            user.requests -= 1
            if not user.requests:
                users.pop(key, None)

    @asynccontextmanager
    async def turn(self, user: _User) -> AsyncIterator[None]:
        """The user's own turn first, so one user never takes two of the process's slots."""
        state = self._state()
        line: list[asyncio.Lock | asyncio.Semaphore] = [user.lock, state.slots]
        if self.per_school:  # the school's turn before one of the process's
            school = state.schools.setdefault(user.school, asyncio.Semaphore(self.per_school))
            line.insert(1, school)
        held: list[asyncio.Lock | asyncio.Semaphore] = []
        try:
            try:
                async with asyncio.timeout(self.wait):
                    for one in line:
                        await one.acquire()
                        held.append(one)
            except TimeoutError:
                raise HTTPException(
                    status_code=503, detail=self.busy, headers={"Retry-After": "5"}
                ) from None
            yield
        finally:
            for one in reversed(held):
                one.release()


SIGN_IN_BUSY = "too many sign-ins right now, try again in a moment"


@dataclass
class _Line:
    slots: asyncio.Semaphore
    keys: dict[Hashable, asyncio.Semaphore] = field(default_factory=dict)
    counts: dict[Hashable, int] = field(default_factory=dict)  # waiting or running


class FairQueue:
    """Turns for anonymous password work. A school (`key`) runs at most `per_key_running` of the
    `running` turns, so one school's flood always leaves turns for the others; how many may
    wait is capped per address, per school and in total, and the rest get 503 at once."""

    def __init__(
        self,
        running: int = 4,
        per_key_running: int = 2,
        per_source: int = 20,
        per_key: int = 40,
        total: int = 200,
        wait: float = 10,
    ) -> None:
        self.running, self.per_key_running, self.wait = running, per_key_running, wait
        self.per_source, self.per_key, self.total = per_source, per_key, total
        self._lines: WeakKeyDictionary[asyncio.AbstractEventLoop, _Line] = WeakKeyDictionary()

    def _line(self) -> _Line:
        loop = asyncio.get_running_loop()
        if loop not in self._lines:
            self._lines[loop] = _Line(asyncio.Semaphore(self.running))
        return self._lines[loop]

    def _refused(self) -> HTTPException:
        return HTTPException(status_code=503, detail=SIGN_IN_BUSY, headers={"Retry-After": "5"})

    @asynccontextmanager
    async def turn(self, key: Hashable, source: Hashable) -> AsyncIterator[None]:
        line = self._line()
        counted = (("all",), ("key", key), ("source", key, source))
        for name, limit in zip(counted, (self.total, self.per_key, self.per_source), strict=True):
            if line.counts.get(name, 0) >= limit:
                raise self._refused()
        for name in counted:
            line.counts[name] = line.counts.get(name, 0) + 1
        own = line.keys.setdefault(key, asyncio.Semaphore(self.per_key_running))
        held: list[asyncio.Semaphore] = []
        try:
            try:
                async with asyncio.timeout(self.wait):
                    for one in (own, line.slots):
                        await one.acquire()
                        held.append(one)
            except TimeoutError:
                raise self._refused() from None
            yield
        finally:
            for one in reversed(held):
                one.release()
            for name in counted:
                line.counts[name] -= 1
                if not line.counts[name]:
                    del line.counts[name]
                    if name == ("key", key):
                        line.keys.pop(key, None)
