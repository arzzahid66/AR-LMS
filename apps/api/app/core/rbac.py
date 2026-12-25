"""Who may do what, and where (RULES R2.2, R2.3; docs/DB-ARCHITECTURE.md §6.1, §10 item 2).

A user's access is the set of their role assignments (`user_roles`): each is a role at one
branch, or at all branches (branch_id NULL). `require_permission` is the one dependency every
school-data route uses; `Access.allowed_branch_ids` is how branch-owned lists are filtered
(None = all branches). A single item outside the user's branches must answer 404, not 403.
"""

from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from fastapi import Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.permissions import (
    ADMIN_KEY,
    PARENT_KEY,
    PERMISSION_SET,
    PERMISSIONS,
    SCHOOL_WIDE_AREAS,
    SYSTEM_ROLES,
)
from app.core.tenancy import CurrentTenantDB

DENIED = "permission denied"


@dataclass(frozen=True)
class Grant:
    assignment_id: UUID
    role_id: UUID
    role_key: str
    role_name: str
    branch_id: UUID | None  # None = all branches
    permissions: frozenset[str]


@dataclass(frozen=True)
class Access:
    user_id: UUID
    grants: tuple[Grant, ...]

    def permissions_at(self, branch_id: UUID | None) -> frozenset[str]:
        """Permissions that apply at one branch; with None only all-branches grants count."""
        out: set[str] = set()
        for g in self.grants:
            if g.branch_id is None or g.branch_id == branch_id:
                out |= g.permissions
        return frozenset(out)

    def all_permissions(self) -> frozenset[str]:
        return frozenset().union(*(g.permissions for g in self.grants))

    def has(self, key: str) -> bool:
        return any(key in g.permissions for g in self.grants)

    def has_global(self, key: str) -> bool:
        return any(key in g.permissions and g.branch_id is None for g in self.grants)

    def allowed_branch_ids(self, key: str | None = None) -> set[UUID] | None:
        """Branches where the user holds `key` (any permission when None). None = all."""
        ids: set[UUID] = set()
        for g in self.grants:
            if (key in g.permissions) if key else bool(g.permissions):
                if g.branch_id is None:
                    return None
                ids.add(g.branch_id)
        return ids

    def covers_branch(self, branch_id: UUID | None) -> bool:
        """May the user hand out access at this branch (None = all branches) at all?"""
        scope = self.allowed_branch_ids()
        if branch_id is None:
            return scope is None
        return scope is None or branch_id in scope

    def can_grant(self, permissions: Iterable[str], branch_id: UUID | None) -> bool:
        """No escalation: only permissions the user holds themselves, only within their branches."""
        return self.covers_branch(branch_id) and set(permissions) <= self.permissions_at(branch_id)


async def load_access(session: AsyncSession, user_id: UUID) -> Access:
    rows = (
        await session.execute(
            text(
                "SELECT ur.id AS assignment_id, ur.branch_id, r.id AS role_id, r.key AS role_key,"
                " r.name AS role_name, r.is_system, rp.permission_key"
                " FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
                " LEFT JOIN role_permissions rp ON rp.role_id = r.id"
                " WHERE ur.user_id = :uid ORDER BY ur.id"
            ),
            {"uid": user_id},
        )
    ).all()
    grants: dict[UUID, dict[str, Any]] = {}
    for r in rows:
        g = grants.setdefault(
            r.assignment_id,
            {
                "assignment_id": r.assignment_id,
                "role_id": r.role_id,
                "role_key": r.role_key,
                "role_name": r.role_name,
                "branch_id": r.branch_id,
                "permissions": set(),
            },
        )
        if r.permission_key in PERMISSION_SET:  # a key dropped from the catalog grants nothing
            g["permissions"].add(r.permission_key)
        if r.is_system and r.role_key == ADMIN_KEY:
            g["permissions"] = set(PERMISSIONS)  # admin = all, whatever the table says
    return Access(
        user_id=user_id,
        grants=tuple(
            Grant(**{**g, "permissions": frozenset(g["permissions"])}) for g in grants.values()
        ),
    )


PermissionGuard = Callable[[CurrentTenantDB], Awaitable[Access]]


def require_permission(key: str, *, school_wide: bool | None = None) -> PermissionGuard:
    """Dependency: 403 unless the user holds `key`; returns their Access.

    School-wide areas (users, roles, sessions, settings) need the permission through an
    all-branches assignment. Pass school_wide=True/False to override the area default.
    """
    if key not in PERMISSION_SET:
        raise ValueError(f"unknown permission {key!r}")
    wide = key.split(".", 1)[0] in SCHOOL_WIDE_AREAS if school_wide is None else school_wide

    async def permission_guard(db: CurrentTenantDB) -> Access:
        if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
            raise HTTPException(status_code=401, detail="not authenticated")
        access = await load_access(db.session, db.user_id)
        if not (access.has_global(key) if wide else access.has(key)):
            raise HTTPException(status_code=403, detail=DENIED)
        return access

    permission_guard.permission = key  # type: ignore[attr-defined]  # route-coverage test
    return permission_guard


def guard(key: str, *, school_wide: bool | None = None) -> Any:
    return Depends(require_permission(key, school_wide=school_wide))


async def require_parent(db: CurrentTenantDB) -> Access:
    """Dependency of the parent portal's routes: 403 unless the user holds the `parent` role.
    What they may read is decided by their own guardian links, never by a permission."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not any(g.role_key == PARENT_KEY for g in access.grants):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_parent.parent_only = True  # type: ignore[attr-defined]  # route-coverage test


def branch_in_scope(access: Access, key: str, branch_id: UUID) -> bool:
    scope = access.allowed_branch_ids(key)
    return scope is None or branch_id in scope


def not_found(what: str) -> HTTPException:
    return HTTPException(status_code=404, detail=f"{what} not found")


# ---- Seeding (new schools, dev seed, tests). Runs inside a tenant-context transaction. ----


async def seed_system_roles(conn: AsyncConnection | AsyncSession) -> None:
    """Create the six system roles for the current school. Idempotent; a role that already
    exists keeps its (possibly edited) permissions."""
    for key, (name, permissions) in SYSTEM_ROLES.items():
        role_id = (
            await conn.execute(
                text(
                    "INSERT INTO roles (key, name, is_system) VALUES (:key, :name, true)"
                    " ON CONFLICT DO NOTHING RETURNING id"
                ),
                {"key": key, "name": name},
            )
        ).scalar_one_or_none()
        if role_id is None:
            continue
        for permission in permissions:
            await conn.execute(
                text("INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"),
                {"r": role_id, "p": permission},
            )


async def grant_role(
    conn: AsyncConnection | AsyncSession,
    user_id: UUID,
    role_key: str,
    branch_id: UUID | None = None,
) -> None:
    await conn.execute(
        text(
            "INSERT INTO user_roles (user_id, role_id, branch_id)"
            " SELECT :uid, id, :bid FROM roles WHERE key = :key"
            # explicit tenant filter: the platform role bypasses RLS and would see every school
            " AND tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid"
            " ON CONFLICT DO NOTHING"
        ),
        {"uid": user_id, "bid": branch_id, "key": role_key},
    )
