"""Helpers shared by the students module (academics, staff, people): branch scope, current
session, per-school number sequences, constraint -> 409 mapping."""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import column as sa_column
from sqlalchemy import table as sa_table
from sqlalchemy import text, update
from sqlalchemy.exc import IntegrityError

from app.core.rbac import Access, branch_in_scope, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB

DENIED_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied or module off"},
    404: {"model": ApiError, "description": "Not found (also outside your branches)"},
    409: {"model": ApiError, "description": "Conflict (duplicate or in use)"},
}


def scope_ids(access: Access, key: str) -> list[UUID] | None:
    """Branch ids where the user holds `key`; None = all branches."""
    ids = access.allowed_branch_ids(key)
    return None if ids is None else sorted(ids)


def require_branch(access: Access, key: str, branch_id: UUID, what: str) -> None:
    """404 (not 403) when the branch is outside the user's branches for `key`."""
    if not branch_in_scope(access, key, branch_id):
        raise not_found(what)


async def current_session_id(db: CurrentTenantDB) -> UUID:
    sid = (
        await db.session.execute(text("SELECT id FROM academic_sessions WHERE is_current"))
    ).scalar_one_or_none()
    if sid is None:
        raise HTTPException(status_code=409, detail="no current academic session is set")
    return UUID(str(sid))


async def next_number(db: CurrentTenantDB, key: str, prefix: str, width: int = 6) -> str:
    """Next per-school number such as STU-000123 (row-locked counter, gaps are fine)."""
    n = (
        await db.session.execute(
            text(
                "INSERT INTO number_sequences (key, last_value) VALUES (:k, 1)"
                " ON CONFLICT (tenant_id, key)"
                " DO UPDATE SET last_value = number_sequences.last_value + 1"
                " RETURNING last_value"
            ),
            {"k": key},
        )
    ).scalar_one()
    return f"{prefix}-{n:0{width}d}"


_TAKEN = {
    "students": "SELECT 1 FROM students WHERE admission_no = :v",
    "staff": "SELECT 1 FROM staff WHERE employee_no = :v",
    "families": "SELECT 1 FROM families WHERE family_no = :v",
}


async def free_number(
    db: CurrentTenantDB, key: str, prefix: str, table: str, width: int = 6
) -> str:
    """Like next_number, but skips numbers someone already typed in by hand."""
    for _ in range(50):
        candidate = await next_number(db, key, prefix, width)
        if (await db.session.execute(text(_TAKEN[table]), {"v": candidate})).first() is None:
            return candidate
    raise HTTPException(status_code=409, detail="could not allocate a number")


async def update_row(
    db: CurrentTenantDB, table: str, row_id: UUID, changes: dict[str, Any]
) -> None:
    """UPDATE <table> SET <changes> WHERE id = row_id, built with SQLAlchemy Core (column names
    come from our own pydantic models, values are bound)."""
    stmt = (
        update(sa_table(table, sa_column("id"), *(sa_column(k) for k in changes)))
        .where(sa_column("id") == row_id)
        .values(**changes)
    )
    await db.session.execute(stmt)


@contextmanager
def conflicts(
    messages: dict[str, str], default: str = "conflicts with existing data"
) -> Iterator[None]:
    """Turn unique/foreign-key violations into 409s. `messages` maps a constraint-name
    fragment to the text. The request transaction is rolled back by the dependency."""
    try:
        yield
    except IntegrityError as exc:
        raw: Any = exc.orig
        state = getattr(raw, "sqlstate", None) or getattr(raw, "pgcode", None)
        if state not in ("23505", "23503", "23514"):
            raise
        detail = str(raw)
        for fragment, message in messages.items():
            if fragment in detail:
                raise HTTPException(status_code=409, detail=message) from exc
        raise HTTPException(status_code=409, detail=default) from exc
