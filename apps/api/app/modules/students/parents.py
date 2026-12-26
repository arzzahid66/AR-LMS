"""Parent logins (flag `parent_portal`): the office gives a guardian a login, and the parent
reads their own children.

A login is a user with exactly the system role `parent`, linked by `guardians.user_id`. A
parent sees only the students linked to their guardian rows in `student_guardians`, never by
name or phone. The temporary password is generated here, returned by the one response that
set it, and kept only as an argon2 hash. These routes never touch a user with any other role.

Whoever sets a password can sign in as the parent, so creating, resetting, enabling and linking
need students.manage in the branch of EVERY child of that login. Create and reset take a turn
(GATE) and hash before they open a database connection; who may not set passwords at all is
refused before the turn. A temporary password works for
TEMPORARY_DAYS. The batch (one section's primary guardians) follows the same rules row by row.
"""

import re
import secrets
from datetime import datetime
from typing import Annotated, Any, Literal, get_args
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.body import body_first
from app.core.flags import require_flag
from app.core.gate import Gate
from app.core.locks import short_lock_wait
from app.core.modules import require_module
from app.core.parents import FLAG, no_store
from app.core.passwords import hash_password_async
from app.core.rbac import (
    Access,
    grant_role,
    guard,
    not_found,
    require_parent,
    require_permission,
)
from app.core.schemas import ApiError
from app.core.tenancy import Auth, CurrentTenantDB, tenant_transaction
from app.core.users import revoke_refresh_tokens
from app.modules.students.common import DENIED_RESP, current_session_id, scope_ids
from app.modules.students.import_check import phone_key
from app.modules.students.people import (
    INSERT_LINK,
    MANAGE,
    VIEW,
    Status,
    StudentDetail,
    _detail,
    _family_visible,
    _resolve_section,
)

PASSWORDS_PER_HOUR = 100  # temporary passwords (new logins and resets) per office user
BATCH_PASSWORDS_PER_HOUR = 600  # the same for the class batch: a whole school in a morning
BATCH_SIZE = 10
TEMPORARY_DAYS = 14
OTHER_BRANCH = "this parent has children in another branch: ask the head office"
BATCH_WAITING = "someone else is making parent logins for this school, try again in a moment"
# Per process. One at a time per office user and per school, two at once in all, the rest wait
# here without a database connection.
GATE = Gate(
    running=2,
    per_school=1,
    per_user=3,
    wait=10,
    too_many="too many password requests at once: wait for the others to finish",
    busy="password requests are busy: try again in a moment",
)
# No look-alikes (0/o, 1/l/i): the password is copied by hand from a printed slip.
_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"

# Mounted by app.main at /api/v1/parent, behind module `students` and the flag.
parent_router = APIRouter(
    tags=["parent"],
    responses={403: {"model": ApiError, "description": "Not a parent, or off"}},
    dependencies=[Depends(no_store)],
)


class LinkedChild(BaseModel):
    id: UUID
    admission_no: str
    first_name: str
    last_name: str | None
    status: Status


class GuardianLogin(BaseModel):
    guardian_id: UUID
    state: Literal["none", "active", "disabled"]
    # The fields below are null for view-only callers (the username is often the phone).
    username: str | None = None
    must_change_password: bool | None = None
    last_login_at: datetime | None = None
    suggested_username: str | None = None  # only while state is "none"
    # Disable is offered: you manage students here and the account is a parent and nothing else.
    manageable: bool = False
    # Create (state "none"), reset and enable are offered: as above, and you manage students in
    # the branch of every child of this login.
    can_reset: bool = False
    # You manage students here, but this login has a child in a branch where you don't: only
    # someone who manages every one of those branches (head office) may create, reset, enable
    # or link. Disable is still yours.
    needs_head_office: bool = False
    children: list[LinkedChild] = []  # what this parent sees (within your branches)
    unlinked_siblings: list[LinkedChild] = []  # same family, NOT seen until linked


class NewLogin(BaseModel):
    username: str | None = Field(default=None, pattern=r"^[A-Za-z0-9._@-]{1,64}$")


class IssuedLogin(BaseModel):
    login: GuardianLogin
    temporary_password: str  # shown once; only its hash is stored
    valid_until: datetime


class UsernameTaken(BaseModel):
    detail: str
    suggested_username: str


def _new_password() -> str:
    return "-".join("".join(secrets.choice(_ALPHABET) for _ in range(4)) for _ in range(3))


async def _hash_first(request: Request) -> None:
    """In the request's turn, before it has a database connection: one password, or one per
    guardian of a batch (one after another, so sign-ins keep their hashing threads)."""
    count = 1
    if request.url.path.endswith("/parent-logins"):
        try:
            count = min(len((await request.json())["guardians"]), BATCH_SIZE)
        except (ValueError, KeyError, TypeError):
            count = 0  # the body is refused below
    made = []
    for _ in range(count):
        password = _new_password()
        made.append((password, await hash_password_async(password)))
    request.state.temporary_passwords = made


async def _may_set_passwords(request: Request) -> None:
    """Before the turn: a caller who may not set passwords never queues and costs no hash. The
    connection goes back at once; the route makes the same checks again."""
    async with tenant_transaction(request, Auth.USER) as db:
        await require_module("students")(db)
        await require_flag(FLAG)(db)
        await require_permission(MANAGE)(db)


router = APIRouter(
    tags=["students: parent logins"],
    responses=DENIED_RESP,
    dependencies=[Depends(require_flag(FLAG))],
    route_class=body_first(
        lambda _: 4096,
        "request too large",
        GATE,
        frozenset({"create_guardian_login", "reset_guardian_login_password", "make_parent_logins"}),
        before=_hash_first,
        check=_may_set_passwords,
    ),
)


async def _guardian_row(
    db: CurrentTenantDB, access: Access, guardian_id: UUID, key: str, lock: bool = False
) -> Any:
    """The guardian, or 404 when missing or the family is outside the caller's branches. With
    `lock`, two office users acting on one guardian take turns."""
    sql = (
        "SELECT g.id, g.family_id, g.user_id, g.phone, f.family_no FROM guardians g"
        " JOIN families f ON f.id = g.family_id WHERE g.id = :id"
    )
    if lock:
        sql += " FOR NO KEY UPDATE OF g"
    row = (await db.session.execute(text(sql), {"id": guardian_id})).first()
    if row is None or not await _family_visible(db, access, row.family_id, key):
        raise not_found("guardian")
    return row


async def _suggest_username(db: CurrentTenantDB, phone: str | None, family_no: str) -> str:
    """The guardian's phone as digits; else (or if taken) one built from the family number."""
    digits = phone_key(phone)
    base = re.sub(r"[^a-z0-9._@-]+", "-", family_no.lower()).strip("-")[:50] or "parent"
    candidates = [digits] if 10 <= len(digits) <= 15 else []
    candidates += [base, *(f"{base}-{n}" for n in range(2, 30))]
    taken = set(
        (
            await db.session.execute(
                text("SELECT lower(username) FROM users WHERE lower(username) = ANY(:c)"),
                {"c": candidates},
            )
        ).scalars()
    )
    return next((c for c in candidates if c not in taken), f"{base}-{secrets.token_hex(4)}")


async def _parent_only(db: CurrentTenantDB, user_id: UUID) -> bool:
    """Exactly the system role `parent`, and that role carries no permission."""
    rows = (
        await db.session.execute(
            text(
                "SELECT r.key = 'parent' AND r.is_system AND NOT EXISTS"
                " (SELECT 1 FROM role_permissions p WHERE p.role_id = r.id)"
                " FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = :u"
            ),
            {"u": user_id},
        )
    ).scalars()
    checks = list(rows)
    return bool(checks) and all(checks)


async def _reaches_other_branches(
    db: CurrentTenantDB, access: Access, guardian_id: UUID, user_id: UUID | None
) -> bool:
    """Has this login (every guardian row of the user; without one, this guardian) a child in a
    branch where the caller does not manage students?"""
    scope = scope_ids(access, MANAGE)
    if scope is None:
        return False
    row = (
        await db.session.execute(
            text(
                "SELECT 1 FROM student_guardians sg JOIN guardians x ON x.id = sg.guardian_id"
                " JOIN students s ON s.id = sg.student_id"
                " WHERE (x.id = :g OR x.user_id = CAST(:u AS uuid))"
                " AND NOT s.branch_id = ANY(:scope) LIMIT 1"
            ),
            {"g": guardian_id, "u": user_id, "scope": scope},
        )
    ).first()
    return row is not None


async def _require_every_branch(
    db: CurrentTenantDB, access: Access, guardian_id: UUID, user_id: UUID | None
) -> None:
    if await _reaches_other_branches(db, access, guardian_id, user_id):
        raise HTTPException(status_code=403, detail=OTHER_BRANCH)


async def _count_password(
    db: CurrentTenantDB, kind: str = "password", count: int = 1, limit: int | None = None
) -> None:
    """The hourly limit, counted in the database (all processes); a request that fails later
    rolls its count back."""
    used = (
        await db.session.execute(
            text(
                "INSERT INTO number_sequences (key, last_value) VALUES ('parent_' ||"
                " CAST(:kind AS text) || ':' || CAST(:me AS text) || '/' ||"
                " to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24'), :n)"
                " ON CONFLICT (tenant_id, key)"
                " DO UPDATE SET last_value = number_sequences.last_value + :n"
                " RETURNING last_value"
            ),
            {"kind": kind, "me": str(db.user_id), "n": count},
        )
    ).scalar_one()
    if used > (limit or PASSWORDS_PER_HOUR):
        raise HTTPException(status_code=429, detail="too many passwords set, try again later")


async def _require_parent_role(db: CurrentTenantDB) -> None:
    """The system role `parent` exists and carries no permission, or no login is made."""
    permissions = (
        await db.session.execute(
            text(
                "SELECT (SELECT count(*) FROM role_permissions p WHERE p.role_id = r.id)"
                " FROM roles r WHERE r.key = 'parent' AND r.is_system"
            )
        )
    ).scalar_one_or_none()
    if permissions is None:
        raise HTTPException(status_code=409, detail="the parent role is missing")
    if permissions:
        raise HTTPException(
            status_code=409, detail="the parent role has office permissions; remove them first"
        )


async def _insert_parent(
    s: AsyncSession, guardian_id: UUID, username: str, password_hash: str
) -> datetime | None:
    """A new parent user for the guardian; the password's expiry, or None (nothing written)
    when the username is taken."""
    row = (
        await s.execute(
            text(
                "INSERT INTO users (username, password_hash, must_change_password,"
                " temp_password_expires_at) VALUES (:u, :h, true,"
                " now() + make_interval(days => :days))"
                " ON CONFLICT DO NOTHING RETURNING id, temp_password_expires_at AS valid_until"
            ),
            {"u": username, "h": password_hash, "days": TEMPORARY_DAYS},
        )
    ).first()
    if row is None:
        return None
    await grant_role(s, row.id, "parent")
    await s.execute(
        text("UPDATE guardians SET user_id = :u WHERE id = :g"), {"u": row.id, "g": guardian_id}
    )
    valid_until: datetime = row.valid_until
    return valid_until


async def _set_temporary_password(s: AsyncSession, user_id: UUID, password_hash: str) -> datetime:
    """Replace the password: every session and reset link of the user stops working."""
    valid_until: datetime = (
        await s.execute(
            text(
                "UPDATE users SET password_hash = :h, must_change_password = true,"
                " temp_password_expires_at = now() + make_interval(days => :days),"
                " failed_login_count = 0, locked_until = NULL,"
                " token_version = token_version + 1 WHERE id = :id"
                " RETURNING temp_password_expires_at"
            ),
            {"h": password_hash, "id": user_id, "days": TEMPORARY_DAYS},
        )
    ).scalar_one()
    await revoke_refresh_tokens(s, user_id)
    await s.execute(
        text(
            "UPDATE password_reset_tokens SET used_at = now()"
            " WHERE user_id = :id AND used_at IS NULL"
        ),
        {"id": user_id},
    )
    return valid_until


async def _login_state(
    db: CurrentTenantDB, access: Access, guardian_id: UUID, key: str = VIEW
) -> GuardianLogin:
    g = await _guardian_row(db, access, guardian_id, key)
    user = None
    if g.user_id is not None:
        user = (
            await db.session.execute(
                text(
                    "SELECT username, status, must_change_password, last_login_at"
                    " FROM users WHERE id = :id"
                ),
                {"id": g.user_id},
            )
        ).one()
    students = (
        await db.session.execute(
            text(
                "SELECT s.id, s.admission_no, s.first_name, s.last_name, s.status, s.family_id,"
                " EXISTS (SELECT 1 FROM student_guardians sg JOIN guardians x"
                "   ON x.id = sg.guardian_id WHERE sg.student_id = s.id"
                "   AND (x.id = :g OR x.user_id = CAST(:u AS uuid))) AS linked"
                " FROM students s WHERE (CAST(:scope AS uuid[]) IS NULL"
                "   OR s.branch_id = ANY(:scope))"
                " AND (s.family_id = :f OR EXISTS (SELECT 1 FROM student_guardians sg"
                "   JOIN guardians x ON x.id = sg.guardian_id WHERE sg.student_id = s.id"
                "   AND (x.id = :g OR x.user_id = CAST(:u AS uuid))))"
                " ORDER BY s.first_name, s.last_name, s.id"
            ),
            {"g": g.id, "u": g.user_id, "f": g.family_id, "scope": scope_ids(access, VIEW)},
        )
    ).all()
    out = GuardianLogin(
        guardian_id=g.id,
        state="none" if user is None else ("active" if user.status == "active" else "disabled"),
        children=[_child(s) for s in students if s.linked],
        unlinked_siblings=[_child(s) for s in students if not s.linked],
    )
    if await _family_visible(db, access, g.family_id, MANAGE):
        every_branch = not await _reaches_other_branches(db, access, g.id, g.user_id)
        out.needs_head_office = not every_branch
        if user is None:
            out.can_reset = every_branch
            if every_branch:
                out.suggested_username = await _suggest_username(db, g.phone, g.family_no)
        else:
            out.must_change_password = user.must_change_password
            out.last_login_at = user.last_login_at
            out.manageable = await _parent_only(db, g.user_id)
            # an account with other roles is staff's: its sign-in name is not shown here
            out.username = user.username if out.manageable else None
            out.can_reset = out.manageable and every_branch
    return out


def _child(row: Any) -> LinkedChild:
    return LinkedChild.model_validate({k: getattr(row, k) for k in LinkedChild.model_fields})


@router.get("/guardians/{guardian_id}/login", operation_id="getGuardianLogin")
async def get_guardian_login(
    guardian_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> GuardianLogin:
    return await _login_state(db, access, guardian_id)


@router.post(
    "/guardians/{guardian_id}/login",
    status_code=201,
    operation_id="createGuardianLogin",
    response_model=IssuedLogin,
    responses={
        409: {"model": UsernameTaken, "description": "Username taken, or already has a login"},
        429: {"model": ApiError, "description": "Too many password requests (now or this hour)"},
        503: {"model": ApiError, "description": "Busy, try again (see Retry-After)"},
    },
)
async def create_guardian_login(
    guardian_id: UUID,
    body: NewLogin,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    request: Request,
    response: Response,
) -> IssuedLogin | JSONResponse:
    s = db.session
    g = await _guardian_row(db, access, guardian_id, MANAGE, lock=True)
    if g.user_id is not None:
        raise HTTPException(status_code=409, detail="this guardian already has a login")
    await _require_every_branch(db, access, g.id, None)
    await _require_parent_role(db)

    username = body.username or await _suggest_username(db, g.phone, g.family_no)
    password, password_hash = request.state.temporary_passwords[0]
    made = await _insert_parent(s, g.id, username, password_hash)
    if made is None:  # nothing was written
        suggestion = await _suggest_username(db, g.phone, g.family_no)
        taken = UsernameTaken(detail="username already taken", suggested_username=suggestion)
        return JSONResponse(status_code=409, content=taken.model_dump())
    await _count_password(db)
    login = await _login_state(db, access, guardian_id, MANAGE)
    response.headers["Cache-Control"] = "no-store"
    return IssuedLogin(login=login, temporary_password=password, valid_until=made)


async def _locked_account(
    db: CurrentTenantDB, access: Access, guardian_id: UUID, every_branch: bool = True
) -> Any:
    """The guardian's user, locked until commit, only if it is a parent and nothing else. The
    row lock also holds off a role being assigned meanwhile (its foreign key needs the row)."""
    g = await _guardian_row(db, access, guardian_id, MANAGE, lock=True)
    if g.user_id is None:
        raise HTTPException(status_code=409, detail="this guardian has no login")
    user = (
        await db.session.execute(
            text("SELECT id, username FROM users WHERE id = :id FOR UPDATE"), {"id": g.user_id}
        )
    ).one()
    if user.id == db.user_id or not await _parent_only(db, user.id):
        raise HTTPException(
            status_code=403,
            detail="this account has other roles; an administrator must manage it",
        )
    if every_branch:
        await _require_every_branch(db, access, g.id, user.id)
    return user


@router.post(
    "/guardians/{guardian_id}/login/reset-password",
    operation_id="resetGuardianLoginPassword",
    responses={
        429: {"model": ApiError, "description": "Too many password requests (now or this hour)"},
        503: {"model": ApiError, "description": "Busy, try again (see Retry-After)"},
    },
)
async def reset_guardian_login_password(
    guardian_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    request: Request,
    response: Response,
) -> IssuedLogin:
    """A new temporary password: every session and reset link of the parent stops working."""
    s = db.session
    user = await _locked_account(db, access, guardian_id)
    await _count_password(db)
    password, password_hash = request.state.temporary_passwords[0]
    valid_until = await _set_temporary_password(s, user.id, password_hash)
    response.headers["Cache-Control"] = "no-store"
    return IssuedLogin(
        login=await _login_state(db, access, guardian_id, MANAGE),
        temporary_password=password,
        valid_until=valid_until,
    )


async def _set_status(
    db: CurrentTenantDB, access: Access, guardian_id: UUID, status: str
) -> GuardianLogin:
    # closing access needs one branch; opening it again needs all of them
    user = await _locked_account(db, access, guardian_id, every_branch=status != "disabled")
    await db.session.execute(
        text(
            "UPDATE users SET status = :s,"
            " token_version = token_version + (CASE WHEN :s = 'disabled' THEN 1 ELSE 0 END)"
            " WHERE id = :id"
        ),
        {"s": status, "id": user.id},
    )
    if status == "disabled":
        await revoke_refresh_tokens(db.session, user.id)
    return await _login_state(db, access, guardian_id, MANAGE)


@router.post("/guardians/{guardian_id}/login/disable", operation_id="disableGuardianLogin")
async def disable_guardian_login(
    guardian_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> GuardianLogin:
    return await _set_status(db, access, guardian_id, "disabled")


@router.post("/guardians/{guardian_id}/login/enable", operation_id="enableGuardianLogin")
async def enable_guardian_login(
    guardian_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> GuardianLogin:
    return await _set_status(db, access, guardian_id, "active")


@router.post("/{student_id}/guardians/{guardian_id}", operation_id="linkGuardian")
async def link_guardian(
    student_id: UUID,
    guardian_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StudentDetail:
    """Link a guardian of the family to a sibling they are not linked to yet (idempotent).
    Needs students.manage for the sibling and every child of that guardian's login."""
    student = await _detail(db, access, student_id, MANAGE)
    g = await _guardian_row(db, access, guardian_id, MANAGE, lock=True)
    if g.family_id != student.family.id:
        raise not_found("guardian")
    await _require_every_branch(db, access, g.id, g.user_id)
    if all(x.id != g.id for x in student.guardians):
        await db.session.execute(
            text(INSERT_LINK),
            {"student_id": student_id, "guardian_id": g.id, "is_primary": False},
        )
    return await _detail(db, access, student_id, MANAGE)


@router.delete("/{student_id}/guardians/{guardian_id}", operation_id="unlinkGuardian")
async def unlink_guardian(
    student_id: UUID,
    guardian_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StudentDetail:
    """The guardian (and their parent login) no longer sees this child; the guardian record
    stays in the family. A student keeps at least one guardian; when the primary one is
    removed, the oldest of the others becomes primary."""
    s = db.session
    await _detail(db, access, student_id, MANAGE)
    # two unlinks of one student take turns, so they can't remove the last two together
    await s.execute(
        text("SELECT 1 FROM students WHERE id = :id FOR NO KEY UPDATE"), {"id": student_id}
    )
    links = (
        await s.execute(
            text(
                "SELECT guardian_id, is_primary FROM student_guardians WHERE student_id = :s"
                " ORDER BY id"
            ),
            {"s": student_id},
        )
    ).all()
    link = next((x for x in links if x.guardian_id == guardian_id), None)
    if link is None:
        raise not_found("guardian")
    if len(links) == 1:
        raise HTTPException(
            status_code=409, detail="a student needs a guardian: add another one first"
        )
    pair = {"s": student_id, "g": guardian_id}
    await s.execute(
        text("DELETE FROM student_guardians WHERE student_id = :s AND guardian_id = :g"), pair
    )
    if link.is_primary:
        await s.execute(
            text(
                "UPDATE student_guardians SET is_primary = true WHERE id = ("
                " SELECT id FROM student_guardians WHERE student_id = :s ORDER BY id LIMIT 1)"
            ),
            {"s": student_id},
        )
    return await _detail(db, access, student_id, MANAGE)


# ---------------------------------------------------------------- a class section at once

RowStatus = Literal["none", "never_signed_in", "active", "disabled", "blocked"]
BlockedReason = Literal["other_branch", "other_roles"]


class BatchChild(BaseModel):
    id: UUID
    admission_no: str
    first_name: str
    last_name: str | None


class ParentLoginRow(BaseModel):
    guardian_id: UUID
    first_name: str
    last_name: str | None
    relation: str
    status: RowStatus
    blocked_reason: BlockedReason | None
    username: str | None
    valid_until: datetime | None  # of an unchanged temporary password; send back in the batch
    children: list[BatchChild]  # this guardian's children in this section


class ParentLoginList(BaseModel):
    class_name: str
    section_name: str
    counts: dict[RowStatus, int]
    rows: list[ParentLoginRow]


class BatchGuardian(BaseModel):
    guardian_id: UUID
    # The row's `valid_until` as listed (null for status "none"): a password set since then
    # by someone else is left alone, so their slip keeps working.
    seen_valid_until: datetime | None = None


class ParentLoginBatch(BaseModel):
    section_id: UUID
    guardians: list[BatchGuardian] = Field(min_length=1, max_length=BATCH_SIZE)


class BatchResult(BaseModel):
    guardian_id: UUID
    outcome: Literal["issued", "skipped"]
    reason: (
        Literal[
            "not_in_section",
            "active",
            "disabled",
            "other_branch",
            "other_roles",
            "changed",
            "username_taken",
        ]
        | None
    ) = None
    username: str | None = None
    temporary_password: str | None = None
    valid_until: datetime | None = None


# The primary guardians of a section's enrolled, active students, with what decides the status.
_SECTION_GUARDIANS = text(
    "SELECT g.id, g.first_name, g.last_name, g.relation, g.phone, f.family_no, g.user_id,"
    " u.username, u.status, u.temp_password_expires_at AS valid_until,"
    # a temporary password nobody has signed in with since it was set, or one that ran out
    " coalesce(u.must_change_password AND (u.last_login_at IS NULL"
    "   OR u.last_login_at < u.temp_password_expires_at - make_interval(days => :days)"
    "   OR u.temp_password_expires_at <= now()), false) AS unused,"
    " coalesce((SELECT bool_and(r.key = 'parent' AND r.is_system AND NOT EXISTS"
    "   (SELECT 1 FROM role_permissions p WHERE p.role_id = r.id))"
    "   FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = g.user_id),"
    "   false) AS parent_only,"
    " CAST(:scope AS uuid[]) IS NOT NULL AND EXISTS (SELECT 1 FROM student_guardians x"
    "   JOIN guardians gx ON gx.id = x.guardian_id JOIN students s ON s.id = x.student_id"
    "   WHERE (gx.id = g.id OR gx.user_id = g.user_id) AND NOT s.branch_id = ANY(:scope))"
    "   AS other_branch,"
    " (SELECT json_agg(json_build_object('id', s.id, 'admission_no', s.admission_no,"
    "     'first_name', s.first_name, 'last_name', s.last_name)"
    "     ORDER BY s.first_name, s.last_name, s.id)"
    "   FROM student_guardians x JOIN students s ON s.id = x.student_id"
    "   JOIN enrollments e ON e.student_id = s.id"
    "   WHERE x.guardian_id = g.id AND s.status = 'active' AND e.section_id = :sec"
    "   AND e.session_id = :session AND e.status = 'enrolled') AS children"
    " FROM guardians g JOIN families f ON f.id = g.family_id"
    " LEFT JOIN users u ON u.id = g.user_id"
    " WHERE g.id IN (SELECT x.guardian_id FROM student_guardians x"
    "   JOIN students s ON s.id = x.student_id JOIN enrollments e ON e.student_id = s.id"
    "   WHERE x.is_primary AND s.status = 'active' AND e.section_id = :sec"
    "   AND e.session_id = :session AND e.status = 'enrolled')"
    " ORDER BY g.first_name, g.last_name, g.id"
)


async def _section_guardians(db: CurrentTenantDB, access: Access, section_id: UUID) -> list[Any]:
    rows = await db.session.execute(
        _SECTION_GUARDIANS,
        {
            "sec": section_id,
            "session": await current_session_id(db),
            "scope": scope_ids(access, MANAGE),
            "days": TEMPORARY_DAYS,
        },
    )
    return list(rows.all())


def _row_status(r: Any) -> tuple[RowStatus, BlockedReason | None]:
    if r.other_branch:
        return "blocked", "other_branch"
    if r.user_id is None:
        return "none", None
    if not r.parent_only:
        return "blocked", "other_roles"
    if r.status != "active":
        return "disabled", None
    return ("never_signed_in" if r.unused else "active"), None


@router.get("/parent-logins", operation_id="listParentLogins")
async def list_parent_logins(
    section_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    response: Response,
) -> ParentLoginList:
    await _resolve_section(db, access, section_id)  # 404 outside your branches
    names = (
        await db.session.execute(
            text(
                "SELECT c.name AS class_name, s.name AS section_name FROM sections s"
                " JOIN classes c ON c.id = s.class_id WHERE s.id = :id"
            ),
            {"id": section_id},
        )
    ).one()
    counts: dict[RowStatus, int] = dict.fromkeys(get_args(RowStatus), 0)
    rows = []
    for r in await _section_guardians(db, access, section_id):
        status, reason = _row_status(r)
        counts[status] += 1
        rows.append(
            ParentLoginRow(
                guardian_id=r.id,
                first_name=r.first_name,
                last_name=r.last_name,
                relation=r.relation,
                status=status,
                blocked_reason=reason,
                username=None if status == "blocked" else r.username,
                valid_until=None if status == "blocked" else r.valid_until,
                children=r.children,
            )
        )
    response.headers["Cache-Control"] = "no-store"  # usernames are often phone numbers
    return ParentLoginList(**names._asdict(), counts=counts, rows=rows)


@router.post(
    "/parent-logins",
    operation_id="makeParentLogins",
    responses={
        429: {"model": ApiError, "description": "Too many password requests (now or this hour)"},
        503: {"model": ApiError, "description": "Busy, try again (see Retry-After)"},
    },
    dependencies=[short_lock_wait(BATCH_WAITING)],
)
async def make_parent_logins(
    body: ParentLoginBatch,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    request: Request,
    response: Response,
) -> list[BatchResult]:
    """New logins (status "none") and new temporary passwords ("never_signed_in"); every other
    row is skipped with the reason. One transaction, one result per guardian, in request order."""
    s = db.session
    await _resolve_section(db, access, body.section_id)
    await _require_parent_role(db)
    wanted = {g.guardian_id: g.seen_valid_until for g in body.guardians}
    # One batch per school at a time (two can't cross on usernames or overwrite each other);
    # then every row it may write, in id order, before it writes any.
    await s.execute(
        text(
            "SELECT pg_advisory_xact_lock(hashtextextended("
            "'parent_logins:' || current_setting('app.tenant_id'), 0))"
        )
    )
    ids = {"ids": list(wanted)}
    await s.execute(
        text("SELECT 1 FROM guardians WHERE id = ANY(:ids) ORDER BY id FOR NO KEY UPDATE"), ids
    )
    await s.execute(
        text(
            "SELECT 1 FROM users WHERE id IN (SELECT user_id FROM guardians WHERE id = ANY(:ids))"
            " ORDER BY id FOR UPDATE"
        ),
        ids,
    )
    found = {r.id: r for r in await _section_guardians(db, access, body.section_id)}
    passwords = iter(request.state.temporary_passwords)
    results: dict[UUID, BatchResult] = {}
    for guardian_id, seen in wanted.items():
        result = results[guardian_id] = BatchResult(guardian_id=guardian_id, outcome="skipped")
        r = found.get(guardian_id)
        if r is None:
            result.reason = "not_in_section"
            continue
        status, blocked = _row_status(r)
        if status == "blocked":
            result.reason = blocked
            continue
        if status == "active" or status == "disabled":
            result.reason = status
            continue
        if r.valid_until != seen:
            result.reason = "changed"
            continue
        password, password_hash = next(passwords)
        if status == "none":
            username, valid_until = r.username, None
            for _ in range(3):  # a single create outside the batch may take the name meanwhile
                username = await _suggest_username(db, r.phone, r.family_no)
                valid_until = await _insert_parent(s, guardian_id, username, password_hash)
                if valid_until:
                    break
            if valid_until is None:
                result.reason = "username_taken"
                continue
        else:
            username = r.username
            valid_until = await _set_temporary_password(s, r.user_id, password_hash)
        result.outcome, result.username = "issued", username
        result.temporary_password, result.valid_until = password, valid_until
    issued = sum(x.outcome == "issued" for x in results.values())
    if issued:
        await _count_password(db, "batch", issued, BATCH_PASSWORDS_PER_HOUR)
    response.headers["Cache-Control"] = "no-store"
    return list(results.values())


# ---------------------------------------------------------------- the parent's own view


class ParentChild(BaseModel):
    id: UUID
    admission_no: str
    first_name: str
    last_name: str | None
    status: Status
    branch_name: str
    class_name: str | None  # current academic session; null when not enrolled
    section_name: str | None


@parent_router.get("/children", operation_id="listMyChildren")
async def list_my_children(
    db: CurrentTenantDB, _: Annotated[Access, Depends(require_parent)]
) -> list[ParentChild]:
    rows = (
        await db.session.execute(
            text(
                "SELECT st.id, st.admission_no, st.first_name, st.last_name, st.status,"
                " b.name AS branch_name, c.name AS class_name, sec.name AS section_name"
                " FROM students st JOIN branches b ON b.id = st.branch_id"
                " LEFT JOIN academic_sessions cur ON cur.is_current"
                " LEFT JOIN enrollments e ON e.student_id = st.id AND e.session_id = cur.id"
                "   AND e.status = 'enrolled'"
                " LEFT JOIN sections sec ON sec.id = e.section_id"
                " LEFT JOIN classes c ON c.id = sec.class_id"
                " WHERE EXISTS (SELECT 1 FROM student_guardians sg JOIN guardians g"
                "   ON g.id = sg.guardian_id WHERE sg.student_id = st.id AND g.user_id = :me)"
                " ORDER BY st.first_name, st.last_name, st.id"
            ),
            {"me": db.user_id},
        )
    ).all()
    return [ParentChild.model_validate(r._asdict()) for r in rows]
