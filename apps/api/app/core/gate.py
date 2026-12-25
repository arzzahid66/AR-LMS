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
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    requests: int = 0  # arriving, waiting or running


@dataclass
class _State:
    slots: asyncio.Semaphore
    users: dict[Hashable, _User] = field(default_factory=dict)


class Gate:
    def __init__(self, running: int = 4, per_user: int = 8, wait: float = 30) -> None:
        self.running, self.per_user, self.wait = running, per_user, wait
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
        if user.requests >= self.per_user:
            raise HTTPException(status_code=429, detail=TOO_MANY, headers={"Retry-After": "5"})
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
        slots = self._state().slots
        held: list[asyncio.Lock | asyncio.Semaphore] = []
        try:
            try:
                async with asyncio.timeout(self.wait):
                    for one in (user.lock, slots):
                        await one.acquire()
                        held.append(one)
            except TimeoutError:
                raise HTTPException(
                    status_code=503, detail=BUSY, headers={"Retry-After": "5"}
                ) from None
            yield
        finally:
            for one in reversed(held):
                one.release()
