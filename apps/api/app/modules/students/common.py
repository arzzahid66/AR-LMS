"""Helpers shared by the students module (academics, staff, people): branch scope, current
session, per-school number sequences, constraint -> 409 mapping."""

from collections.abc import Collection, Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import column as sa_column
from sqlalchemy import table as sa_table
from sqlalchemy import text, update
from sqlalchemy.exc import IntegrityError

from app.core.locks import LOCK_WAIT, lock_timeout_as_503
from app.core.modules import students_cap
from app.core.rbac import Access, branch_in_scope, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB, set_lock_wait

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


_TAKEN = {
    "students": "SELECT admission_no FROM students WHERE admission_no = ANY(:v)",
    "staff": "SELECT employee_no FROM staff WHERE employee_no = ANY(:v)",
    "families": "SELECT family_no FROM families WHERE family_no = ANY(:v)",
}


async def free_numbers(
    db: CurrentTenantDB,
    key: str,
    prefix: str,
    table: str,
    count: int,
    width: int = 6,
    avoid: Collection[str] = (),
) -> list[str]:
    """`count` new per-school numbers such as STU-000123 (row-locked counter, gaps are fine),
    skipping numbers someone already typed in by hand, and those in `avoid`. However many were
    typed ahead of the counter, it walks past them and stays at the last number given out; a
    single huge typed number moves nothing."""
    if count <= 0:
        return []
    last = (
        await db.session.execute(
            text(
                "INSERT INTO number_sequences (key, last_value) VALUES (:k, 0)"
                " ON CONFLICT (tenant_id, key)"
                " DO UPDATE SET last_value = number_sequences.last_value"
                " RETURNING last_value"
            ),
            {"k": key},
        )
    ).scalar_one()
    out: list[str] = []
    while len(out) < count:  # ends: only finitely many numbers are taken
        size = count - len(out) + 200
        candidates = [f"{prefix}-{n:0{width}d}" for n in range(last + 1, last + size + 1)]
        taken = set((await db.session.execute(text(_TAKEN[table]), {"v": candidates})).scalars())
        for candidate in candidates:
            last += 1
            if candidate not in taken and candidate not in avoid:
                out.append(candidate)
                if len(out) == count:
                    break
    await db.session.execute(
        text("UPDATE number_sequences SET last_value = :n WHERE key = :k"), {"n": last, "k": key}
    )
    return out


async def free_number(
    db: CurrentTenantDB, key: str, prefix: str, table: str, width: int = 6
) -> str:
    """One number for a form. A running import holds the school's counters: the wait is short
    (app/core/locks.py)."""
    before = await set_lock_wait(db.session, LOCK_WAIT)
    with lock_timeout_as_503():
        number = (await free_numbers(db, key, prefix, table, 1, width))[0]
    await set_lock_wait(db.session, before)  # later statements wait as before
    return number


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


class PlanUsage(BaseModel):
    """The plan's student limit against the school's active students. A warning only: nothing
    is ever refused because of it (RULES R11.1)."""

    cap: int | None  # None = the plan sets no limit
    active_students: int  # the whole school, every branch
    reached: bool  # at or above the cap


async def plan_usage(db: CurrentTenantDB) -> PlanUsage:
    """The limit in force is the one on the school's `students` module: the plan's, or the
    per-school override that replaced it."""
    row = (
        await db.session.execute(
            text(
                "SELECT (SELECT limits -> 'students_cap' FROM tenant_modules"
                "  WHERE module_key = 'students') AS cap,"
                " (SELECT count(*) FROM students WHERE status = 'active') AS active"
            )
        )
    ).one()
    cap = students_cap(row.cap)
    return PlanUsage(
        cap=cap, active_students=row.active, reached=cap is not None and row.active >= cap
    )
