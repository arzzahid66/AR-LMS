"""A form must not hang behind a running import (which holds its locks until it commits): it
waits a short while, then answers 503 with nothing saved. The web gives up after 5 s, and a
write that commits after that is reported to the person as failed.

Routes whose writes can wait behind an import take `dependencies=[SHORT_LOCK_WAIT]`.
"""

from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from typing import Any

from fastapi import Depends, HTTPException
from sqlalchemy.exc import DBAPIError

from app.core.tenancy import CurrentTenantDB, set_lock_wait

LOCK_WAIT = "2500ms"  # per lock; a request meets at most one lock an import holds
IMPORT_RUNNING = "an import is running, try again in a moment"


@contextmanager
def lock_timeout_as_503(detail: str = IMPORT_RUNNING) -> Iterator[None]:
    """The database transaction is dead after a lock timeout, so the request rolls back whole."""
    try:
        yield
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) != "55P03":  # lock_not_available
            raise
        raise HTTPException(status_code=503, detail=detail, headers={"Retry-After": "5"}) from None


def short_lock_wait(detail: str) -> Any:
    """The same short wait with words for what the request is really waiting behind."""

    async def dependency(db: CurrentTenantDB) -> AsyncIterator[None]:
        await set_lock_wait(db.session, LOCK_WAIT)  # for this request's transaction only
        with lock_timeout_as_503(detail):
            yield

    return Depends(dependency, scope="function")


SHORT_LOCK_WAIT = short_lock_wait(IMPORT_RUNNING)
