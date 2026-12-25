"""Roles, permissions, users and their branch-scoped role assignments (RULES R2.2, R2.3).

Guards: nobody grants or revokes access they don't hold themselves (no escalation), the last
active admin can't be disabled or lose admin, and nobody changes their own roles. Ids from
another school are invisible (RLS) and answer 404.
"""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.passwords import MAX_LENGTH, hash_password_async, password_problem
from app.core.permissions import ADMIN_KEY, PARENT_KEY, PERMISSION_SET, PERMISSIONS
from app.core.rbac import Access, guard, load_access, not_found
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED, ApiError
from app.core.tenancy import CurrentTenantDB

router = APIRouter(prefix="/api/v1", tags=["iam"], responses={**TENANT_ERRORS, **UNAUTHORIZED})
DENIED_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied / escalation / guard"},
    404: {"model": ApiError, "description": "Not found (also for other schools' ids)"},
}


def _forbidden(detail: str) -> HTTPException:
    return HTTPException(status_code=403, detail=detail)


# ---------------------------------------------------------------- permissions & roles


class Role(BaseModel):
    id: UUID
    key: str
    name: str
    is_system: bool
    permissions: list[str]


class RoleCreate(BaseModel):
    key: str = Field(pattern=r"^[a-z][a-z0-9_]{1,39}$")
    name: str = Field(min_length=1, max_length=100)
    permissions: list[str] = []


class RoleUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=100)


class RolePermissions(BaseModel):
    permissions: list[str]


def _check_known(permissions: list[str]) -> set[str]:
    unknown = sorted(set(permissions) - PERMISSION_SET)
    if unknown:
        raise HTTPException(status_code=422, detail=f"unknown permission: {unknown[0]}")
    return set(permissions)


async def _role(db: CurrentTenantDB, role_id: UUID, lock: bool = False) -> Role:
    row = (
        await db.session.execute(
            text(
                "SELECT id, key, name, is_system FROM roles WHERE id = :id FOR UPDATE"
                if lock
                else "SELECT id, key, name, is_system FROM roles WHERE id = :id"
            ),
            {"id": role_id},
        )
    ).first()
    if row is None:
        raise not_found("role")
    perms = (
        await db.session.execute(
            text("SELECT permission_key FROM role_permissions WHERE role_id = :id"), {"id": role_id}
        )
    ).scalars()
    permissions = (
        list(PERMISSIONS)
        if row.is_system and row.key == ADMIN_KEY
        else sorted(p for p in perms if p in PERMISSION_SET)
    )
    return Role(
        id=row.id, key=row.key, name=row.name, is_system=row.is_system, permissions=permissions
    )


@router.get("/permissions", operation_id="listPermissions", responses=DENIED_RESP)
async def list_permissions(_: Annotated[Access, guard("roles.view")]) -> list[str]:
    return list(PERMISSIONS)


@router.get("/roles", operation_id="listRoles", responses=DENIED_RESP)
async def list_roles(db: CurrentTenantDB, _: Annotated[Access, guard("roles.view")]) -> list[Role]:
    ids = (
        (await db.session.execute(text("SELECT id FROM roles ORDER BY is_system DESC, key")))
        .scalars()
        .all()
    )
    return [await _role(db, i) for i in ids]


@router.get("/roles/{role_id}", operation_id="getRole", responses=DENIED_RESP)
async def get_role(
    role_id: UUID, db: CurrentTenantDB, _: Annotated[Access, guard("roles.view")]
) -> Role:
    return await _role(db, role_id)


async def _write_permissions(db: CurrentTenantDB, role_id: UUID, wanted: set[str]) -> None:
    s = db.session
    await s.execute(
        text(
            "DELETE FROM role_permissions WHERE role_id = :r AND NOT (permission_key = ANY(:keep))"
        ),
        {"r": role_id, "keep": sorted(wanted)},
    )
    for p in sorted(wanted):
        await s.execute(
            text(
                "INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"
                " ON CONFLICT DO NOTHING"
            ),
            {"r": role_id, "p": p},
        )


@router.post("/roles", status_code=201, operation_id="createRole", responses=DENIED_RESP)
async def create_role(
    body: RoleCreate, db: CurrentTenantDB, access: Annotated[Access, guard("roles.manage")]
) -> Role:
    wanted = _check_known(body.permissions)
    if not access.can_grant(wanted, None):
        raise _forbidden("cannot grant permissions you do not have")
    role_id = (
        await db.session.execute(
            text(
                "INSERT INTO roles (key, name, is_system) VALUES (:k, :n, false)"
                " ON CONFLICT DO NOTHING RETURNING id"
            ),
            {"k": body.key, "n": body.name},
        )
    ).scalar_one_or_none()
    if role_id is None:
        raise HTTPException(status_code=409, detail="a role with this key already exists")
    await _write_permissions(db, role_id, wanted)
    return await _role(db, role_id)


@router.patch("/roles/{role_id}", operation_id="renameRole", responses=DENIED_RESP)
async def rename_role(
    role_id: UUID,
    body: RoleUpdate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("roles.manage")],
) -> Role:
    role = await _role(db, role_id)
    if role.is_system:
        raise _forbidden("system roles cannot be renamed")
    await db.session.execute(
        text("UPDATE roles SET name = :n WHERE id = :id"), {"n": body.name, "id": role_id}
    )  # the key never changes
    return await _role(db, role_id)


@router.put(
    "/roles/{role_id}/permissions", operation_id="setRolePermissions", responses=DENIED_RESP
)
async def set_role_permissions(
    role_id: UUID,
    body: RolePermissions,
    db: CurrentTenantDB,
    access: Annotated[Access, guard("roles.manage")],
) -> Role:
    role = await _role(db, role_id, lock=True)
    if role.is_system and role.key == ADMIN_KEY:
        raise _forbidden("the admin role always has every permission")
    wanted = _check_known(body.permissions)
    if wanted and role.is_system and role.key == PARENT_KEY:
        raise _forbidden("the parent role cannot have office permissions")
    changed = wanted ^ set(role.permissions)  # added and removed
    if not access.can_grant(changed, None):
        raise _forbidden("cannot grant permissions you do not have")
    await _write_permissions(db, role_id, wanted)
    return await _role(db, role_id)


@router.delete(
    "/roles/{role_id}", status_code=204, operation_id="deleteRole", responses=DENIED_RESP
)
async def delete_role(
    role_id: UUID, db: CurrentTenantDB, _: Annotated[Access, guard("roles.manage")]
) -> Response:
    role = await _role(db, role_id)
    if role.is_system:
        raise _forbidden("system roles cannot be deleted")
    used = (
        await db.session.execute(
            text("SELECT count(*) FROM user_roles WHERE role_id = :id"), {"id": role_id}
        )
    ).scalar_one()
    if used:
        raise HTTPException(status_code=409, detail="role is assigned to users")
    await db.session.execute(
        text("DELETE FROM role_permissions WHERE role_id = :id"), {"id": role_id}
    )
    await db.session.execute(text("DELETE FROM roles WHERE id = :id"), {"id": role_id})
    return Response(status_code=204)


# ---------------------------------------------------------------------------- users


class Assignment(BaseModel):
    id: UUID
    role_id: UUID
    role_key: str
    branch_id: UUID | None


class User(BaseModel):
    id: UUID
    username: str
    email: str | None
    phone: str | None
    status: str
    must_change_password: bool
    last_login_at: datetime | None
    roles: list[Assignment]


class UserCreate(BaseModel):
    username: str = Field(pattern=r"^[A-Za-z0-9._@-]{1,64}$")
    # Temporary password chosen by the admin; the user must change it at first login.
    temporary_password: str = Field(min_length=1, max_length=MAX_LENGTH)
    email: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=40)


class AssignRole(BaseModel):
    role_id: UUID
    branch_id: UUID | None = None  # None = all branches


async def _user(db: CurrentTenantDB, user_id: UUID, lock: bool = False) -> User:
    row = (
        await db.session.execute(
            text(
                "SELECT id, username, email, phone, status, must_change_password,"
                " last_login_at FROM users WHERE id = :id FOR UPDATE"
                if lock
                else "SELECT id, username, email, phone, status, must_change_password,"
                " last_login_at FROM users WHERE id = :id"
            ),
            {"id": user_id},
        )
    ).first()
    if row is None:
        raise not_found("user")
    assignments = (
        await db.session.execute(
            text(
                "SELECT ur.id, ur.role_id, r.key AS role_key, ur.branch_id FROM user_roles ur"
                " JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = :id ORDER BY ur.id"
            ),
            {"id": user_id},
        )
    ).all()
    return User(**row._asdict(), roles=[Assignment(**a._asdict()) for a in assignments])


@router.get("/users", operation_id="listUsers", responses=DENIED_RESP)
async def list_users(db: CurrentTenantDB, _: Annotated[Access, guard("users.view")]) -> list[User]:
    ids = (
        (await db.session.execute(text("SELECT id FROM users ORDER BY lower(username)")))
        .scalars()
        .all()
    )
    return [await _user(db, i) for i in ids]


@router.get("/users/{user_id}", operation_id="getUser", responses=DENIED_RESP)
async def get_user(
    user_id: UUID, db: CurrentTenantDB, _: Annotated[Access, guard("users.view")]
) -> User:
    return await _user(db, user_id)


@router.post("/users", status_code=201, operation_id="createUser", responses=DENIED_RESP)
async def create_user(
    body: UserCreate, db: CurrentTenantDB, _: Annotated[Access, guard("users.manage")]
) -> User:
    problem = password_problem(body.temporary_password, body.username)
    if problem:
        raise HTTPException(status_code=400, detail=problem)
    user_id = (
        await db.session.execute(
            text(
                "INSERT INTO users (username, email, phone, password_hash, must_change_password)"
                " VALUES (:u, :e, :p, :h, true) ON CONFLICT DO NOTHING RETURNING id"
            ),
            {
                "u": body.username,
                "e": body.email,
                "p": body.phone,
                "h": await hash_password_async(body.temporary_password),
            },
        )
    ).scalar_one_or_none()
    if user_id is None:
        raise HTTPException(status_code=409, detail="username already taken")
    return await _user(db, user_id)


def _self_check(db: CurrentTenantDB, user_id: UUID) -> None:
    if db.user_id == user_id:
        raise _forbidden("you cannot change your own access")


async def _lock_admin_role(db: CurrentTenantDB) -> None:
    """Serialises admin-affecting changes so two requests can't each remove 'the other' admin."""
    await db.session.execute(
        text("SELECT id FROM roles WHERE key = :k AND is_system FOR UPDATE"), {"k": ADMIN_KEY}
    )


async def _other_active_admins(db: CurrentTenantDB, excluding: UUID) -> int:
    count: int = (
        await db.session.execute(
            text(
                "SELECT count(DISTINCT u.id) FROM users u"
                " JOIN user_roles ur ON ur.user_id = u.id AND ur.branch_id IS NULL"
                " JOIN roles r ON r.id = ur.role_id AND r.key = :k AND r.is_system"
                " WHERE u.status = 'active' AND u.id <> :ex"
            ),
            {"k": ADMIN_KEY, "ex": excluding},
        )
    ).scalar_one()
    return count


async def _is_admin(db: CurrentTenantDB, user_id: UUID) -> bool:
    return bool(
        (
            await db.session.execute(
                text(
                    "SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
                    " WHERE ur.user_id = :u AND ur.branch_id IS NULL AND r.key = :k AND r.is_system"
                ),
                {"u": user_id, "k": ADMIN_KEY},
            )
        ).first()
    )


async def _role_permissions(db: CurrentTenantDB, role_id: UUID) -> set[str]:
    return set((await _role(db, role_id)).permissions)


async def _set_status(db: CurrentTenantDB, user_id: UUID, status: str) -> User:
    _self_check(db, user_id)
    await _lock_admin_role(db)
    target = await _user(db, user_id, lock=True)
    access = await load_access(db.session, db.user_id)  # type: ignore[arg-type]
    for a in target.roles:  # can't act on someone holding more access than you
        if not access.can_grant(await _role_permissions(db, a.role_id), a.branch_id):
            raise _forbidden("cannot change a user with more access than you")
    if (
        status == "disabled"
        and await _is_admin(db, user_id)
        and not await _other_active_admins(db, user_id)
    ):
        raise HTTPException(status_code=409, detail="cannot disable the last active admin")
    await db.session.execute(
        text(
            "UPDATE users SET status = :s,"
            " token_version = token_version + (CASE WHEN :s = 'disabled' THEN 1 ELSE 0 END)"
            " WHERE id = :id"
        ),
        {"s": status, "id": user_id},
    )
    if status == "disabled":
        await db.session.execute(
            text(
                "UPDATE refresh_tokens SET revoked_at = now()"
                " WHERE user_id = :id AND revoked_at IS NULL"
            ),
            {"id": user_id},
        )
    return await _user(db, user_id)


@router.post("/users/{user_id}/disable", operation_id="disableUser", responses=DENIED_RESP)
async def disable_user(
    user_id: UUID, db: CurrentTenantDB, _: Annotated[Access, guard("users.manage")]
) -> User:
    return await _set_status(db, user_id, "disabled")


@router.post("/users/{user_id}/enable", operation_id="enableUser", responses=DENIED_RESP)
async def enable_user(
    user_id: UUID, db: CurrentTenantDB, _: Annotated[Access, guard("users.manage")]
) -> User:
    return await _set_status(db, user_id, "active")


@router.post(
    "/users/{user_id}/roles", status_code=201, operation_id="assignRole", responses=DENIED_RESP
)
async def assign_role(
    user_id: UUID,
    body: AssignRole,
    db: CurrentTenantDB,
    access: Annotated[Access, guard("users.manage")],
) -> User:
    _self_check(db, user_id)
    await _user(db, user_id)
    permissions = await _role_permissions(db, body.role_id)  # 404 for unknown/other-school role
    if body.branch_id is not None:
        found = (
            await db.session.execute(
                text("SELECT 1 FROM branches WHERE id = :id"), {"id": body.branch_id}
            )
        ).first()
        if found is None:
            raise not_found("branch")
    if not access.can_grant(permissions, body.branch_id):
        raise _forbidden("cannot grant access you do not have")
    new_id = (
        await db.session.execute(
            text(
                "INSERT INTO user_roles (user_id, role_id, branch_id) VALUES (:u, :r, :b)"
                " ON CONFLICT DO NOTHING RETURNING id"
            ),
            {"u": user_id, "r": body.role_id, "b": body.branch_id},
        )
    ).scalar_one_or_none()
    if new_id is None:
        raise HTTPException(status_code=409, detail="user already has this role here")
    return await _user(db, user_id)


@router.delete(
    "/users/{user_id}/roles/{assignment_id}", operation_id="removeRole", responses=DENIED_RESP
)
async def remove_role(
    user_id: UUID,
    assignment_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard("users.manage")],
) -> User:
    _self_check(db, user_id)
    await _lock_admin_role(db)
    target = await _user(db, user_id)
    a = next((x for x in target.roles if x.id == assignment_id), None)
    if a is None:
        raise not_found("assignment")
    if not access.can_grant(await _role_permissions(db, a.role_id), a.branch_id):
        raise _forbidden("cannot revoke access you do not have")
    if (
        a.role_key == ADMIN_KEY
        and a.branch_id is None
        and not await _other_active_admins(db, user_id)
    ):
        raise HTTPException(status_code=409, detail="cannot remove the last admin")
    await db.session.execute(text("DELETE FROM user_roles WHERE id = :id"), {"id": assignment_id})
    return await _user(db, user_id)
