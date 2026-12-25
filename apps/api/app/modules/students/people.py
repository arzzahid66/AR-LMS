"""Students, guardians, families and enrollment (permissions students.view / students.manage).

A student belongs to a branch; a student outside the user's branches answers 404. Siblings share
a family (pick an existing one at admission). Names are never identifiers: admission_no is
unique per school, auto-generated when blank (STU-000123) and editable. One enrollment row per
student per academic session.
"""

from datetime import date
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.locks import SHORT_LOCK_WAIT
from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.students.common import (
    DENIED_RESP,
    PlanUsage,
    conflicts,
    current_session_id,
    free_number,
    plan_usage,
    require_branch,
    scope_ids,
    update_row,
)

router = APIRouter(tags=["students: people"], responses=DENIED_RESP)
# `/{student_id}` routes: included last so they never shadow the static paths.
item_router = APIRouter(tags=["students: people"], responses=DENIED_RESP)

VIEW = "students.view"
MANAGE = "students.manage"
Status = Literal["active", "inactive", "alumni"]
Gender = Literal["male", "female", "other"]

STUDENT_CONFLICTS = {
    "students_admission_no_key": "admission number already exists",
    "enrollments_roll_key": "roll number is already taken in this section",
}


# Shared with the CSV import (imports.py): both write a student the same way. `id` NULL = generated.
INSERT_FAMILY = (
    "INSERT INTO families (id, family_no, primary_phone, address)"
    " VALUES (coalesce(CAST(:id AS uuid), uuidv7()), :no, :phone, :address)"
)
INSERT_GUARDIAN = (
    "INSERT INTO guardians (id, family_id, first_name, last_name, relation, phone, cnic, email)"
    " VALUES (coalesce(CAST(:id AS uuid), uuidv7()), :family_id, :first_name, :last_name,"
    " :relation, :phone, :cnic, :email)"
)
INSERT_STUDENT = (
    "INSERT INTO students (id, branch_id, admission_no, family_id, first_name, last_name, dob,"
    " gender, form_b_no, blood_group, religion, nationality, admitted_on, medical_notes,"
    " emergency_name, emergency_phone) VALUES (coalesce(CAST(:id AS uuid), uuidv7()),"
    " :branch_id, :admission_no, :family_id, :first_name, :last_name, :dob, :gender, :form_b_no,"
    " :blood_group, :religion, :nationality, :admitted_on, :medical_notes, :emergency_name,"
    " :emergency_phone)"
)
INSERT_LINK = (
    "INSERT INTO student_guardians (student_id, guardian_id, is_primary)"
    " VALUES (:student_id, :guardian_id, :is_primary)"
)
INSERT_ENROLLMENT = (
    "INSERT INTO enrollments (student_id, session_id, section_id, roll_no)"
    " VALUES (:student_id, :session_id, :section_id, :roll_no)"
)


class GuardianIn(BaseModel):
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str | None = Field(default=None, max_length=100)
    relation: str = Field(min_length=1, max_length=30)
    phone: str | None = Field(default=None, max_length=30)
    cnic: str | None = Field(default=None, max_length=20)
    email: str | None = Field(default=None, max_length=200)
    is_primary: bool = False


class GuardianUpdate(BaseModel):
    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    last_name: str | None = Field(default=None, max_length=100)
    relation: str | None = Field(default=None, min_length=1, max_length=30)
    phone: str | None = Field(default=None, max_length=30)
    cnic: str | None = Field(default=None, max_length=20)
    email: str | None = Field(default=None, max_length=200)


class GuardianOut(BaseModel):
    id: UUID
    family_id: UUID
    first_name: str
    last_name: str | None
    relation: str
    phone: str | None
    cnic: str | None
    email: str | None
    is_primary: bool = False


class StudentFields(BaseModel):
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str | None = Field(default=None, max_length=100)
    dob: date | None = None
    gender: Gender | None = None
    form_b_no: str | None = Field(default=None, max_length=30)
    blood_group: str | None = Field(default=None, max_length=5)
    religion: str | None = Field(default=None, max_length=50)
    nationality: str | None = Field(default=None, max_length=50)
    admitted_on: date | None = None
    medical_notes: str | None = Field(default=None, max_length=2000)
    emergency_name: str | None = Field(default=None, max_length=100)
    emergency_phone: str | None = Field(default=None, max_length=30)


class StudentCreate(StudentFields):
    admission_no: str | None = Field(default=None, min_length=1, max_length=40)
    branch_id: UUID | None = None  # default: the section's branch, else the main branch
    family_id: UUID | None = None  # siblings: pick an existing family
    family_address: str | None = Field(default=None, max_length=500)
    guardians: list[GuardianIn] = Field(default_factory=list, max_length=6)
    section_id: UUID | None = None  # enroll in the current session
    roll_no: int | None = Field(default=None, gt=0, le=9999)


class StudentUpdate(BaseModel):
    admission_no: str | None = Field(default=None, min_length=1, max_length=40)
    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    last_name: str | None = Field(default=None, max_length=100)
    dob: date | None = None
    gender: Gender | None = None
    form_b_no: str | None = Field(default=None, max_length=30)
    blood_group: str | None = Field(default=None, max_length=5)
    religion: str | None = Field(default=None, max_length=50)
    nationality: str | None = Field(default=None, max_length=50)
    admitted_on: date | None = None
    medical_notes: str | None = Field(default=None, max_length=2000)
    emergency_name: str | None = Field(default=None, max_length=100)
    emergency_phone: str | None = Field(default=None, max_length=30)


class StatusBody(BaseModel):
    status: Status


class EnrollBody(BaseModel):
    section_id: UUID
    roll_no: int | None = Field(default=None, gt=0, le=9999)  # blank = next free number


class EnrollmentOut(BaseModel):
    session_id: UUID
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    roll_no: int | None
    status: str


class StudentRow(BaseModel):
    id: UUID
    admission_no: str
    branch_id: UUID
    family_id: UUID
    first_name: str
    last_name: str | None
    gender: str | None
    status: Status
    guardian_name: str | None
    guardian_phone: str | None
    class_id: UUID | None
    class_name: str | None
    section_id: UUID | None
    section_name: str | None
    roll_no: int | None


class StudentPage(BaseModel):
    items: list[StudentRow]
    total: int
    page: int
    page_size: int


class FamilyOut(BaseModel):
    id: UUID
    family_no: str
    primary_phone: str | None
    address: str | None
    # A guardian of this family has a parent login: a child added to the family is linked to the
    # family's guardians, so that parent will see the new child.
    has_parent_login: bool = False


class Sibling(BaseModel):
    id: UUID
    admission_no: str
    first_name: str
    last_name: str | None


class StudentDetail(StudentFields):
    id: UUID
    admission_no: str
    branch_id: UUID
    status: Status
    family: FamilyOut
    guardians: list[GuardianOut]
    enrollment: EnrollmentOut | None
    siblings: list[Sibling]


class FamilyDetail(FamilyOut):
    guardians: list[GuardianOut]
    students: list[Sibling]


# ---------------------------------------------------------------- reads

_ROW_SQL = (
    "SELECT st.id, st.admission_no, st.branch_id, st.family_id, st.first_name, st.last_name,"
    " st.gender, st.status,"
    " g.name AS guardian_name, g.phone AS guardian_phone,"
    " c.id AS class_id, c.name AS class_name, sec.id AS section_id, sec.name AS section_name,"
    " e.roll_no, count(*) OVER () AS total"
    " FROM students st"
    " LEFT JOIN LATERAL (SELECT trim(g.first_name || ' ' || coalesce(g.last_name, '')) AS name,"
    "   g.phone FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id"
    "   WHERE sg.student_id = st.id ORDER BY sg.is_primary DESC, sg.id LIMIT 1) g ON true"
    " LEFT JOIN academic_sessions cur ON cur.is_current"
    " LEFT JOIN enrollments e ON e.student_id = st.id AND e.session_id = cur.id"
    "   AND e.status = 'enrolled'"
    " LEFT JOIN sections sec ON sec.id = e.section_id"
    " LEFT JOIN classes c ON c.id = sec.class_id"
    " WHERE (CAST(:q AS text) IS NULL OR st.admission_no ILIKE :q"
    "   OR (st.first_name || ' ' || coalesce(st.last_name, '')) ILIKE :q"
    "   OR g.name ILIKE :q OR (g.phone ILIKE :q AND"
    "     (CAST(:mscope AS uuid[]) IS NULL OR st.branch_id = ANY(:mscope))))"
    " AND (CAST(:cls AS uuid) IS NULL OR c.id = :cls)"
    " AND (CAST(:sec AS uuid) IS NULL OR sec.id = :sec)"
    " AND (CAST(:bid AS uuid) IS NULL OR st.branch_id = :bid)"
    " AND (CAST(:st AS text) IS NULL OR st.status = :st)"
    " AND (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
    " ORDER BY st.first_name, st.last_name, st.id LIMIT :lim OFFSET :off"
)


@router.get("", operation_id="listStudents")
async def list_students(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    q: Annotated[str | None, Field(max_length=100)] = None,
    class_id: UUID | None = None,
    section_id: UUID | None = None,
    branch_id: UUID | None = None,
    status: Status | None = None,
    page: Annotated[int, Field(ge=1)] = 1,
    page_size: Annotated[int, Field(ge=1, le=200)] = 50,
) -> StudentPage:
    rows = (
        await db.session.execute(
            text(_ROW_SQL),
            {
                "q": f"%{q.strip()}%" if q and q.strip() else None,
                "cls": class_id,
                "sec": section_id,
                "bid": branch_id,
                "st": status,
                "scope": scope_ids(access, VIEW),
                "mscope": scope_ids(access, MANAGE),
                "lim": page_size,
                "off": (page - 1) * page_size,
            },
        )
    ).all()
    items = []
    for r in rows:
        d = {k: v for k, v in r._asdict().items() if k != "total"}
        if not branch_in_scope(access, MANAGE, r.branch_id):
            d["guardian_phone"] = _mask_tail(d["guardian_phone"], 3)
        items.append(StudentRow(**d))
    return StudentPage(
        items=items,
        total=rows[0].total if rows else 0,
        page=page,
        page_size=page_size,
    )


@router.get("/plan-usage", operation_id="getStudentPlanUsage")
async def get_plan_usage(
    db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> PlanUsage:
    """For the office's "your plan covers N students" notice. School-wide numbers."""
    return await plan_usage(db)


def _mask_tail(value: str | None, keep: int) -> str | None:
    """Replace every letter/digit except the last `keep` with `*` (dashes stay)."""
    if not value:
        return value
    total = sum(ch.isalnum() for ch in value)
    seen = 0
    out = []
    for ch in value:
        if ch.isalnum():
            seen += 1
            out.append(ch if seen > total - keep else "*")
        else:
            out.append(ch)
    return "".join(out)


def _mask_email(value: str | None) -> str | None:
    if not value:
        return value
    local, _, domain = value.partition("@")
    return f"{local[:1]}***@{domain}" if domain else "***"


def _guardian_out(row: dict[str, Any], can_manage: bool) -> GuardianOut:
    """View-only callers (no students.manage in the branch) see masked CNIC, phone and email."""
    if not can_manage:
        row = {
            **row,
            "cnic": _mask_tail(row.get("cnic"), 1),
            "phone": _mask_tail(row.get("phone"), 3),
            "email": _mask_email(row.get("email")),
        }
    return GuardianOut(**row)


async def _guardians(db: CurrentTenantDB, student_id: UUID, can_manage: bool) -> list[GuardianOut]:
    rows = await db.session.execute(
        text(
            "SELECT g.id, g.family_id, g.first_name, g.last_name, g.relation, g.phone, g.cnic,"
            " g.email, sg.is_primary FROM student_guardians sg"
            " JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = :id"
            " ORDER BY sg.is_primary DESC, g.id"
        ),
        {"id": student_id},
    )
    return [_guardian_out(r._asdict(), can_manage) for r in rows]


async def _enrollment(db: CurrentTenantDB, student_id: UUID) -> EnrollmentOut | None:
    row = (
        await db.session.execute(
            text(
                "SELECT e.session_id, e.section_id, sec.name AS section_name, c.id AS class_id,"
                " c.name AS class_name, e.roll_no, e.status FROM enrollments e"
                " JOIN academic_sessions a ON a.id = e.session_id AND a.is_current"
                " JOIN sections sec ON sec.id = e.section_id JOIN classes c ON c.id = sec.class_id"
                " WHERE e.student_id = :id"
            ),
            {"id": student_id},
        )
    ).first()
    return EnrollmentOut(**row._asdict()) if row else None


async def _detail(db: CurrentTenantDB, access: Access, student_id: UUID, key: str) -> StudentDetail:
    s = db.session
    row = (
        await s.execute(
            text(
                "SELECT id, admission_no, branch_id, family_id, first_name, last_name, dob,"
                " gender, form_b_no, blood_group, religion, nationality, status, admitted_on,"
                " medical_notes, emergency_name, emergency_phone FROM students WHERE id = :id"
            ),
            {"id": student_id},
        )
    ).first()
    if row is None:
        raise not_found("student")
    require_branch(access, key, row.branch_id, "student")
    can_manage = branch_in_scope(access, MANAGE, row.branch_id)
    data = row._asdict()
    if not can_manage:
        data["medical_notes"] = None
    family = (
        await s.execute(
            text(
                "SELECT f.id, f.family_no, f.primary_phone, f.address, EXISTS (SELECT 1"
                " FROM guardians pl WHERE pl.family_id = f.id AND pl.user_id IS NOT NULL)"
                " AS has_parent_login FROM families f WHERE f.id = :id"
            ),
            {"id": data.pop("family_id")},
        )
    ).one()
    siblings = await s.execute(
        text(
            "SELECT id, admission_no, first_name, last_name FROM students"
            " WHERE family_id = :f AND id <> :id"
            " AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope)) ORDER BY id"
        ),
        {"f": family.id, "id": student_id, "scope": scope_ids(access, VIEW)},
    )
    return StudentDetail(
        **data,
        family=FamilyOut(
            **{
                **family._asdict(),
                "primary_phone": family.primary_phone
                if can_manage
                else _mask_tail(family.primary_phone, 3),
            }
        ),
        guardians=await _guardians(db, student_id, can_manage),
        enrollment=await _enrollment(db, student_id),
        siblings=[Sibling(**r._asdict()) for r in siblings],
    )


async def _family_visible(
    db: CurrentTenantDB, access: Access, family_id: UUID, key: str = MANAGE
) -> bool:
    """A family is visible when it has a student in the user's branches for `key`, or has no
    students yet and the user holds `key` in at least one branch."""
    row = (
        await db.session.execute(
            text(
                "SELECT 1 FROM families f WHERE f.id = :id AND ("
                " (NOT EXISTS (SELECT 1 FROM students s WHERE s.family_id = f.id)"
                "   AND (CAST(:scope AS uuid[]) IS NULL"
                "     OR cardinality(CAST(:scope AS uuid[])) > 0))"
                " OR EXISTS (SELECT 1 FROM students s WHERE s.family_id = f.id"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR s.branch_id = ANY(:scope))))"
            ),
            {"id": family_id, "scope": scope_ids(access, key)},
        )
    ).first()
    return row is not None


@router.get("/families", operation_id="searchFamilies")
async def search_families(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    q: Annotated[str | None, Field(max_length=100)] = None,
) -> list[FamilyDetail]:
    """Pick an existing family for a sibling (this school only; max 25 results)."""
    scope = scope_ids(access, VIEW)
    like = f"%{q.strip()}%" if q and q.strip() else None
    fams = (
        await db.session.execute(
            text(
                # pm.ok: phones match only where the caller holds students.manage
                # (same rule as _family_visible).
                "SELECT f.id, f.family_no, f.primary_phone, f.address, EXISTS (SELECT 1"
                " FROM guardians pl WHERE pl.family_id = f.id AND pl.user_id IS NOT NULL)"
                " AS has_parent_login FROM families f"
                " CROSS JOIN LATERAL (SELECT CAST(:mscope AS uuid[]) IS NULL"
                "   OR (cardinality(CAST(:mscope AS uuid[])) > 0"
                "     AND NOT EXISTS (SELECT 1 FROM students s WHERE s.family_id = f.id))"
                "   OR EXISTS (SELECT 1 FROM students s WHERE s.family_id = f.id"
                "     AND s.branch_id = ANY(:mscope)) AS ok) pm"
                " WHERE (CAST(:q AS text) IS NULL OR f.family_no ILIKE :q"
                "   OR (f.primary_phone ILIKE :q AND pm.ok)"
                "   OR EXISTS (SELECT 1 FROM guardians g WHERE g.family_id = f.id AND"
                "     (g.first_name || ' ' || coalesce(g.last_name, '') ILIKE :q"
                "      OR (g.phone ILIKE :q AND pm.ok)))"
                "   OR EXISTS (SELECT 1 FROM students s WHERE s.family_id = f.id AND"
                "     (s.first_name || ' ' || coalesce(s.last_name, '') ILIKE :q"
                "      OR s.admission_no ILIKE :q)))"
                " AND (NOT EXISTS (SELECT 1 FROM students s WHERE s.family_id = f.id)"
                "   OR EXISTS (SELECT 1 FROM students s WHERE s.family_id = f.id"
                "     AND (CAST(:scope AS uuid[]) IS NULL OR s.branch_id = ANY(:scope))))"
                " ORDER BY f.family_no LIMIT 25"
            ),
            {"q": like, "scope": scope, "mscope": scope_ids(access, MANAGE)},
        )
    ).all()
    out = []
    for f in fams:
        guardians = await db.session.execute(
            text(
                "SELECT id, family_id, first_name, last_name, relation, phone, cnic, email"
                " FROM guardians WHERE family_id = :f ORDER BY id"
            ),
            {"f": f.id},
        )
        students = await db.session.execute(
            text(
                "SELECT id, admission_no, first_name, last_name FROM students"
                " WHERE family_id = :f"
                " AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
                " ORDER BY id"
            ),
            {"f": f.id, "scope": scope},
        )
        can_manage = await _family_visible(db, access, f.id, MANAGE)
        out.append(
            FamilyDetail(
                **{
                    **f._asdict(),
                    "primary_phone": f.primary_phone
                    if can_manage
                    else _mask_tail(f.primary_phone, 3),
                },
                guardians=[_guardian_out(g._asdict(), can_manage) for g in guardians],
                students=[Sibling(**x._asdict()) for x in students],
            )
        )
    return out


# ---------------------------------------------------------------- writes


async def _resolve_section(
    db: CurrentTenantDB, access: Access, section_id: UUID
) -> tuple[UUID, UUID, int | None]:
    """(branch_id, section_id, capacity); 404 if missing or outside the user's branches."""
    row = (
        await db.session.execute(
            text(
                "SELECT c.branch_id, sec.capacity FROM sections sec"
                " JOIN classes c ON c.id = sec.class_id WHERE sec.id = :id"
            ),
            {"id": section_id},
        )
    ).first()
    if row is None:
        raise not_found("section")
    require_branch(access, MANAGE, row.branch_id, "section")
    return row.branch_id, section_id, row.capacity


async def _enroll(
    db: CurrentTenantDB,
    access: Access,
    student_id: UUID,
    student_branch: UUID,
    section_id: UUID,
    roll_no: int | None,
) -> None:
    s = db.session
    branch, _, capacity = await _resolve_section(db, access, section_id)
    if branch != student_branch:
        raise HTTPException(status_code=422, detail="section belongs to another branch")
    session_id = await current_session_id(db)
    current = (
        await s.execute(
            text(
                "SELECT id, section_id FROM enrollments WHERE student_id = :s AND session_id = :a"
            ),
            {"s": student_id, "a": session_id},
        )
    ).first()
    if capacity is not None and (current is None or current.section_id != section_id):
        # serialise parallel enrollments into this section before counting
        await s.execute(
            text("SELECT 1 FROM sections WHERE id = :id FOR UPDATE"), {"id": section_id}
        )
        count = (
            await s.execute(
                text(
                    "SELECT count(*) FROM enrollments WHERE session_id = :a AND section_id = :sec"
                    " AND status = 'enrolled'"
                ),
                {"a": session_id, "sec": section_id},
            )
        ).scalar_one()
        if count >= capacity:
            raise HTTPException(status_code=409, detail="section is full")
    if roll_no is None:
        roll_no = (
            await s.execute(
                text(
                    "SELECT coalesce(max(roll_no), 0) + 1 FROM enrollments"
                    " WHERE session_id = :a AND section_id = :sec"
                ),
                {"a": session_id, "sec": section_id},
            )
        ).scalar_one()
    with conflicts(STUDENT_CONFLICTS):
        if current is None:
            await s.execute(
                text(INSERT_ENROLLMENT),
                {
                    "student_id": student_id,
                    "session_id": session_id,
                    "section_id": section_id,
                    "roll_no": roll_no,
                },
            )
        else:
            await s.execute(
                text(
                    "UPDATE enrollments SET section_id = :sec, roll_no = :roll,"
                    " status = 'enrolled' WHERE id = :id"
                ),
                {"sec": section_id, "roll": roll_no, "id": current.id},
            )


async def _add_guardian(
    db: CurrentTenantDB, family_id: UUID, student_id: UUID, g: GuardianIn
) -> UUID:
    gid = (
        await db.session.execute(
            text(INSERT_GUARDIAN + " RETURNING id"),
            {"id": None, "family_id": family_id, **g.model_dump(exclude={"is_primary"})},
        )
    ).scalar_one()
    await db.session.execute(
        text(INSERT_LINK),
        {"student_id": student_id, "guardian_id": gid, "is_primary": g.is_primary},
    )
    return UUID(str(gid))


@router.post("", status_code=201, operation_id="createStudent", dependencies=[SHORT_LOCK_WAIT])
async def create_student(
    body: StudentCreate, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> StudentDetail:
    s = db.session
    if body.family_id is None and not body.guardians:
        raise HTTPException(status_code=422, detail="add at least one guardian or pick a family")
    # branch: from the section, else the request, else the main branch (all must be in scope)
    branch_id = body.branch_id
    if body.section_id is not None:
        section_branch, _, _ = await _resolve_section(db, access, body.section_id)
        if branch_id is not None and branch_id != section_branch:
            raise HTTPException(status_code=422, detail="section belongs to another branch")
        branch_id = section_branch
    if branch_id is None:
        branch_id = (
            await s.execute(text("SELECT id FROM branches WHERE is_main AND is_active"))
        ).scalar_one_or_none()
        if branch_id is None:
            raise HTTPException(status_code=422, detail="branch_id is required")
    require_branch(access, MANAGE, branch_id, "branch")
    exists = (
        await s.execute(
            text("SELECT 1 FROM branches WHERE id = :id AND is_active"), {"id": branch_id}
        )
    ).first()
    if exists is None:
        raise not_found("branch")

    family_id = body.family_id
    existing_guardians: list[UUID] = []
    if family_id is not None:
        if not await _family_visible(db, access, family_id):
            raise not_found("family")
        existing_guardians = list(
            (
                await s.execute(
                    text("SELECT id FROM guardians WHERE family_id = :f ORDER BY id"),
                    {"f": family_id},
                )
            ).scalars()
        )
    else:
        lead = next((g for g in body.guardians if g.is_primary), body.guardians[0])
        family_no = await free_number(db, "family", "FAM", "families", 5)
        family_id = (
            await s.execute(
                text(INSERT_FAMILY + " RETURNING id"),
                {"id": None, "no": family_no, "phone": lead.phone, "address": body.family_address},
            )
        ).scalar_one()

    admission_no = body.admission_no or await free_number(db, "admission", "STU", "students")
    fields = body.model_dump(include=set(StudentFields.model_fields), exclude_none=False)
    with conflicts(STUDENT_CONFLICTS):
        student_id = (
            await s.execute(
                text(INSERT_STUDENT + " RETURNING id"),
                {
                    **fields,
                    "id": None,
                    "branch_id": branch_id,
                    "admission_no": admission_no,
                    "family_id": family_id,
                },
            )
        ).scalar_one()
    primary_seen = False
    for g in body.guardians:
        await _add_guardian(db, family_id, student_id, g)
        primary_seen = primary_seen or g.is_primary
    for gid in existing_guardians:  # siblings share the family's existing guardians
        await s.execute(
            text(INSERT_LINK),
            {"student_id": student_id, "guardian_id": gid, "is_primary": False},
        )
    if not primary_seen:
        await s.execute(
            text(
                "UPDATE student_guardians SET is_primary = true WHERE id = ("
                " SELECT id FROM student_guardians WHERE student_id = :s ORDER BY id LIMIT 1)"
            ),
            {"s": student_id},
        )
    if body.section_id is not None:
        await _enroll(db, access, student_id, branch_id, body.section_id, body.roll_no)
    return await _detail(db, access, student_id, MANAGE)


@router.get("/guardians/{guardian_id}", operation_id="getGuardian")
async def get_guardian(
    guardian_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> GuardianOut:
    return await _guardian(db, access, guardian_id, VIEW)


async def _guardian(
    db: CurrentTenantDB, access: Access, guardian_id: UUID, key: str
) -> GuardianOut:
    row = (
        await db.session.execute(
            text(
                "SELECT id, family_id, first_name, last_name, relation, phone, cnic, email"
                " FROM guardians WHERE id = :id"
            ),
            {"id": guardian_id},
        )
    ).first()
    if row is None or not await _family_visible(db, access, row.family_id, key):
        raise not_found("guardian")
    can_manage = await _family_visible(db, access, row.family_id, MANAGE)
    return _guardian_out(row._asdict(), can_manage)


@router.patch("/guardians/{guardian_id}", operation_id="updateGuardian")
async def update_guardian(
    guardian_id: UUID,
    body: GuardianUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> GuardianOut:
    await _guardian(db, access, guardian_id, MANAGE)
    changes = body.model_dump(exclude_unset=True)
    if "first_name" in changes and changes["first_name"] is None:
        raise HTTPException(status_code=422, detail="first_name cannot be empty")
    if "relation" in changes and changes["relation"] is None:
        raise HTTPException(status_code=422, detail="relation cannot be empty")
    if changes:
        await update_row(db, "guardians", guardian_id, changes)
    return await _guardian(db, access, guardian_id, MANAGE)


@item_router.get("/{student_id}", operation_id="getStudent")
async def get_student(
    student_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> StudentDetail:
    return await _detail(db, access, student_id, VIEW)


@item_router.patch("/{student_id}", operation_id="updateStudent", dependencies=[SHORT_LOCK_WAIT])
async def update_student(
    student_id: UUID,
    body: StudentUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StudentDetail:
    await _detail(db, access, student_id, MANAGE)
    changes = body.model_dump(exclude_unset=True)
    for required in ("first_name", "admission_no"):
        if required in changes and changes[required] is None:
            raise HTTPException(status_code=422, detail=f"{required} cannot be empty")
    if changes:
        with conflicts(STUDENT_CONFLICTS):
            await update_row(db, "students", student_id, changes)
    return await _detail(db, access, student_id, MANAGE)


@item_router.put("/{student_id}/status", operation_id="setStudentStatus")
async def set_student_status(
    student_id: UUID,
    body: StatusBody,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StudentDetail:
    await _detail(db, access, student_id, MANAGE)
    await db.session.execute(
        text("UPDATE students SET status = :st WHERE id = :id"),
        {"st": body.status, "id": student_id},
    )
    return await _detail(db, access, student_id, MANAGE)


@item_router.put(
    "/{student_id}/enrollment", operation_id="enrollStudent", dependencies=[SHORT_LOCK_WAIT]
)
async def enroll_student(
    student_id: UUID,
    body: EnrollBody,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StudentDetail:
    detail = await _detail(db, access, student_id, MANAGE)
    if detail.status != "active":
        raise HTTPException(status_code=409, detail="only active students can be enrolled")
    await _enroll(db, access, student_id, detail.branch_id, body.section_id, body.roll_no)
    return await _detail(db, access, student_id, MANAGE)


@item_router.post("/{student_id}/guardians", status_code=201, operation_id="addGuardian")
async def add_guardian(
    student_id: UUID,
    body: GuardianIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StudentDetail:
    detail = await _detail(db, access, student_id, MANAGE)
    if body.is_primary:
        await db.session.execute(
            text("UPDATE student_guardians SET is_primary = false WHERE student_id = :s"),
            {"s": student_id},
        )
    await _add_guardian(db, detail.family.id, student_id, body)
    return await _detail(db, access, student_id, MANAGE)
