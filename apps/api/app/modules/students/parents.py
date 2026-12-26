"""Parent logins (flag `parent_portal`): the office gives a guardian a login, and the parent
reads their own children.

A login is a user with exactly the system role `parent`, linked by `guardians.user_id`. A
parent sees only the students linked to their guardian rows in `student_guardians`, never by
name or phone. The temporary password is generated here, returned by the one response that
set it, and kept only as an argon2 hash. These routes never touch a user with any other role.

Whoever sets a password can sign in as the parent, so creating, resetting, enabling and linking
need students.manage in the branch of EVERY child of that login. Create and reset take a turn
(GATE) and hash before they open a database connection.
"""

import re
import secrets
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.body import body_first
from app.core.flags import require_flag
from app.core.gate import Gate
from app.core.parents import FLAG
from app.core.passwords import hash_password_async
from app.core.rbac import Access, grant_role, guard, not_found, require_parent
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.core.users import revoke_refresh_tokens
from app.modules.students.common import DENIED_RESP, scope_ids
from app.modules.students.import_check import phone_key
from app.modules.students.people import (
    INSERT_LINK,
    MANAGE,
    VIEW,
    Status,
    StudentDetail,
    _detail,
    _family_visible,
)

PASSWORDS_PER_HOUR = 100  # temporary passwords (new logins and resets) per office user
OTHER_BRANCH = "this parent has children in another branch: ask the head office"
# Per process. One at a time per office user, two at once in all, the rest wait here without a
# database connection.
GATE = Gate(
    running=2,
    per_user=3,
    wait=10,
    too_many="too many password requests at once: wait for the others to finish",
    busy="password requests are busy: try again in a moment",
)
# No look-alikes (0/o, 1/l/i): the password is copied by hand from a printed slip.
_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"

# Mounted by app.main at /api/v1/parent, behind module `students` and the flag.
parent_router = APIRouter(
    tags=["parent"], responses={403: {"model": ApiError, "description": "Not a parent, or off"}}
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


class UsernameTaken(BaseModel):
    detail: str
    suggested_username: str


def _new_password() -> str:
    return "-".join("".join(secrets.choice(_ALPHABET) for _ in range(4)) for _ in range(3))


async def _hash_first(request: Request) -> None:
    """In the request's turn, before it has a database connection."""
    password = _new_password()
    request.state.temporary_password = (password, await hash_password_async(password))


router = APIRouter(
    tags=["students: parent logins"],
    responses=DENIED_RESP,
    dependencies=[Depends(require_flag(FLAG))],
    route_class=body_first(
        lambda _: 4096,
        "request too large",
        GATE,
        frozenset({"create_guardian_login", "reset_guardian_login_password"}),
        before=_hash_first,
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


async def _count_password(db: CurrentTenantDB) -> None:
    """The hourly limit, counted in the database (all processes); a request that fails later
    rolls its count back."""
    used = (
        await db.session.execute(
            text(
                "INSERT INTO number_sequences (key, last_value) VALUES ('parent_password:' ||"
                " CAST(:me AS text) || '/' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24'), 1)"
                " ON CONFLICT (tenant_id, key)"
                " DO UPDATE SET last_value = number_sequences.last_value + 1"
                " RETURNING last_value"
            ),
            {"me": str(db.user_id)},
        )
    ).scalar_one()
    if used > PASSWORDS_PER_HOUR:
        raise HTTPException(status_code=429, detail="too many passwords set, try again later")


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
            out.username = user.username
            out.must_change_password = user.must_change_password
            out.last_login_at = user.last_login_at
            out.manageable = await _parent_only(db, g.user_id)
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
    if (
        await s.execute(
            text(
                "SELECT 1 FROM roles r JOIN role_permissions p ON p.role_id = r.id"
                " WHERE r.key = 'parent' AND r.is_system LIMIT 1"
            )
        )
    ).first():
        raise HTTPException(
            status_code=409, detail="the parent role has office permissions; remove them first"
        )

    username = body.username or await _suggest_username(db, g.phone, g.family_no)
    password, password_hash = request.state.temporary_password
    user_id = (
        await s.execute(
            text(
                "INSERT INTO users (username, password_hash, must_change_password)"
                " VALUES (:u, :h, true) ON CONFLICT DO NOTHING RETURNING id"
            ),
            {"u": username, "h": password_hash},
        )
    ).scalar_one_or_none()
    if user_id is None:  # nothing was written
        suggestion = await _suggest_username(db, g.phone, g.family_no)
        taken = UsernameTaken(detail="username already taken", suggested_username=suggestion)
        return JSONResponse(status_code=409, content=taken.model_dump())
    await _count_password(db)
    await grant_role(s, user_id, "parent")
    await s.execute(
        text("UPDATE guardians SET user_id = :u WHERE id = :g"), {"u": user_id, "g": g.id}
    )
    login = await _login_state(db, access, guardian_id, MANAGE)
    if not login.manageable:  # the school has no system `parent` role: create nothing
        raise HTTPException(status_code=409, detail="the parent role is missing")
    response.headers["Cache-Control"] = "no-store"
    return IssuedLogin(login=login, temporary_password=password)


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
    password, password_hash = request.state.temporary_password
    await s.execute(
        text(
            "UPDATE users SET password_hash = :h, must_change_password = true,"
            " failed_login_count = 0, locked_until = NULL,"
            " token_version = token_version + 1 WHERE id = :id"
        ),
        {"h": password_hash, "id": user.id},
    )
    await revoke_refresh_tokens(s, user.id)
    await s.execute(
        text(
            "UPDATE password_reset_tokens SET used_at = now()"
            " WHERE user_id = :id AND used_at IS NULL"
        ),
        {"id": user.id},
    )
    response.headers["Cache-Control"] = "no-store"
    return IssuedLogin(
        login=await _login_state(db, access, guardian_id, MANAGE), temporary_password=password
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
