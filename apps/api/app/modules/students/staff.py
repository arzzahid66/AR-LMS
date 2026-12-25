"""Basic staff records (permissions staff.view / staff.manage), branch-scoped.

A staff member may be linked to an existing login (users.id of the same school); linking does
not grant any role. Employee numbers are per school, auto-generated when blank.
"""

from datetime import date, time
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.schemas import LocalTime
from app.core.tenancy import CurrentTenantDB
from app.modules.students.common import (
    DENIED_RESP,
    conflicts,
    free_number,
    require_branch,
    scope_ids,
    update_row,
)

router = APIRouter(tags=["students: staff"], responses=DENIED_RESP)

VIEW = "staff.view"
MANAGE = "staff.manage"


class StaffOut(BaseModel):
    id: UUID
    user_id: UUID | None
    branch_id: UUID
    employee_no: str
    name: str
    designation: str | None
    cnic: str | None
    phone: str | None
    joined_on: date | None
    status: Literal["active", "inactive"]
    shift_start: time | None
    shift_end: time | None


class StaffPage(BaseModel):
    items: list[StaffOut]
    total: int
    page: int
    page_size: int


class StaffCreate(BaseModel):
    branch_id: UUID
    name: str = Field(min_length=1, max_length=200)
    employee_no: str | None = Field(default=None, min_length=1, max_length=40)
    designation: str | None = Field(default=None, max_length=100)
    cnic: str | None = Field(default=None, max_length=20)
    phone: str | None = Field(default=None, max_length=30)
    joined_on: date | None = None
    user_id: UUID | None = None
    shift_start: LocalTime | None = None
    shift_end: LocalTime | None = None


class StaffUpdate(BaseModel):
    branch_id: UUID | None = None
    name: str | None = Field(default=None, min_length=1, max_length=200)
    employee_no: str | None = Field(default=None, min_length=1, max_length=40)
    designation: str | None = Field(default=None, max_length=100)
    cnic: str | None = Field(default=None, max_length=20)
    phone: str | None = Field(default=None, max_length=30)
    joined_on: date | None = None
    user_id: UUID | None = None
    status: Literal["active", "inactive"] | None = None
    shift_start: LocalTime | None = None
    shift_end: LocalTime | None = None


def _check_shift(start: time | None, end: time | None) -> None:
    if start is not None and end is not None and end <= start:
        raise HTTPException(status_code=422, detail="shift_end must be after shift_start")


STAFF_CONFLICTS = {
    "staff_employee_no_key": "employee number already exists",
    "staff_user_key": "this login is already linked to another staff member",
    "sections_class_teacher_id_fkey": "staff member is a class teacher",
}


async def _check_user(
    db: CurrentTenantDB, access: Access, user_id: UUID | None, branch_id: UUID
) -> None:
    """The login must exist and hold a role scoped to this branch (an all-branches role does not
    count), unless the caller can manage users there."""
    if user_id is None:
        return
    found = (
        await db.session.execute(text("SELECT 1 FROM users WHERE id = :id"), {"id": user_id})
    ).first()
    if found is None:
        raise HTTPException(status_code=422, detail="unknown user")
    if branch_in_scope(access, "users.manage", branch_id):
        return
    has_role = (
        await db.session.execute(
            text("SELECT 1 FROM user_roles WHERE user_id = :u AND branch_id = :b LIMIT 1"),
            {"u": user_id, "b": branch_id},
        )
    ).first()
    if has_role is None:
        raise HTTPException(status_code=422, detail="user has no role in this branch")


async def _staff(db: CurrentTenantDB, access: Access, staff_id: UUID, key: str) -> StaffOut:
    row = (
        await db.session.execute(
            text(
                "SELECT id, user_id, branch_id, employee_no, name, designation, cnic, phone,"
                " joined_on, status, shift_start, shift_end FROM staff WHERE id = :id"
            ),
            {"id": staff_id},
        )
    ).first()
    if row is None:
        raise not_found("staff")
    require_branch(access, key, row.branch_id, "staff")
    return StaffOut(**row._asdict())


@router.get("/staff", operation_id="listStaff")
async def list_staff(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    q: Annotated[str | None, Field(max_length=100)] = None,
    branch_id: UUID | None = None,
    status: Literal["active", "inactive"] | None = None,
    page: Annotated[int, Field(ge=1)] = 1,
    page_size: Annotated[int, Field(ge=1, le=200)] = 50,
) -> StaffPage:
    params = {
        "q": f"%{q.strip()}%" if q and q.strip() else None,
        "bid": branch_id,
        "st": status,
        "scope": scope_ids(access, VIEW),
        "lim": page_size,
        "off": (page - 1) * page_size,
    }
    rows = (
        await db.session.execute(
            text(
                "SELECT id, user_id, branch_id, employee_no, name, designation, cnic, phone,"
                " joined_on, status, shift_start, shift_end, count(*) OVER () AS total FROM staff"
                " WHERE (CAST(:q AS text) IS NULL OR name ILIKE :q OR employee_no ILIKE :q"
                " OR phone ILIKE :q)"
                " AND (CAST(:bid AS uuid) IS NULL OR branch_id = :bid)"
                " AND (CAST(:st AS text) IS NULL OR status = :st)"
                " AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
                " ORDER BY name, id LIMIT :lim OFFSET :off"
            ),
            params,
        )
    ).all()
    return StaffPage(
        items=[StaffOut(**{k: v for k, v in r._asdict().items() if k != "total"}) for r in rows],
        total=rows[0].total if rows else 0,
        page=page,
        page_size=page_size,
    )


@router.post("/staff", status_code=201, operation_id="createStaff")
async def create_staff(
    body: StaffCreate, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> StaffOut:
    require_branch(access, MANAGE, body.branch_id, "branch")
    branch = (
        await db.session.execute(
            text("SELECT 1 FROM branches WHERE id = :id"), {"id": body.branch_id}
        )
    ).first()
    if branch is None:
        raise not_found("branch")
    await _check_user(db, access, body.user_id, body.branch_id)
    _check_shift(body.shift_start, body.shift_end)
    employee_no = body.employee_no or await free_number(db, "employee", "EMP", "staff", 4)
    with conflicts(STAFF_CONFLICTS):
        new_id = (
            await db.session.execute(
                text(
                    "INSERT INTO staff (user_id, branch_id, employee_no, name, designation,"
                    " cnic, phone, joined_on, shift_start, shift_end) VALUES (:user_id,"
                    " :branch_id, :employee_no, :name, :designation, :cnic, :phone, :joined_on,"
                    " :shift_start, :shift_end) RETURNING id"
                ),
                {**body.model_dump(exclude={"employee_no"}), "employee_no": employee_no},
            )
        ).scalar_one()
    return await _staff(db, access, new_id, MANAGE)


@router.get("/staff/{staff_id}", operation_id="getStaff")
async def get_staff(
    staff_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> StaffOut:
    return await _staff(db, access, staff_id, VIEW)


@router.patch("/staff/{staff_id}", operation_id="updateStaff")
async def update_staff(
    staff_id: UUID,
    body: StaffUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StaffOut:
    current = await _staff(db, access, staff_id, MANAGE)
    changes = body.model_dump(exclude_unset=True)
    if changes.get("branch_id") is not None:
        require_branch(access, MANAGE, changes["branch_id"], "branch")
        branch = (
            await db.session.execute(
                text("SELECT 1 FROM branches WHERE id = :id"), {"id": changes["branch_id"]}
            )
        ).first()
        if branch is None:
            raise not_found("branch")
    for required in ("name", "employee_no", "branch_id", "status"):
        if required in changes and changes[required] is None:
            raise HTTPException(status_code=422, detail=f"{required} cannot be empty")
    _check_shift(
        changes.get("shift_start", current.shift_start),
        changes.get("shift_end", current.shift_end),
    )
    branch_id = changes.get("branch_id") or current.branch_id
    if "user_id" in changes or branch_id != current.branch_id:  # a move re-checks the login
        await _check_user(db, access, changes.get("user_id", current.user_id), branch_id)
    if changes:
        with conflicts(STAFF_CONFLICTS):
            await update_row(db, "staff", staff_id, changes)
    return await _staff(db, access, staff_id, MANAGE)
