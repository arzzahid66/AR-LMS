"""Classes, sections, subjects (permissions academics.view / academics.manage).

Classes belong to a branch; sections follow their class's branch. A class or section outside
the user's branches answers 404. Subjects are school-wide, so changing them needs the
permission through an all-branches assignment.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.locks import SHORT_LOCK_WAIT
from app.core.rbac import Access, guard, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.students.common import (
    DENIED_RESP,
    conflicts,
    require_branch,
    scope_ids,
)

router = APIRouter(tags=["students: academics"], responses=DENIED_RESP)

VIEW = "academics.view"
MANAGE = "academics.manage"


class SectionOut(BaseModel):
    id: UUID
    class_id: UUID
    name: str
    capacity: int | None
    class_teacher_id: UUID | None
    class_teacher_name: str | None
    student_count: int  # enrolled in the current session


class ClassOut(BaseModel):
    id: UUID
    branch_id: UUID
    name: str
    level_order: int
    subject_ids: list[UUID]
    sections: list[SectionOut]


class ClassCreate(BaseModel):
    branch_id: UUID
    name: str = Field(min_length=1, max_length=100)
    level_order: int = Field(default=0, ge=0, le=100)


class ClassUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    level_order: int | None = Field(default=None, ge=0, le=100)


class ClassSubjects(BaseModel):
    subject_ids: list[UUID]


class SectionCreate(BaseModel):
    class_id: UUID
    name: str = Field(min_length=1, max_length=50)
    capacity: int | None = Field(default=None, gt=0, le=500)


class SectionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=50)
    capacity: int | None = Field(default=None, gt=0, le=500)


class ClassTeacher(BaseModel):
    staff_id: UUID | None


class Subject(BaseModel):
    id: UUID
    name: str
    code: str | None


class SubjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    code: str | None = Field(default=None, min_length=1, max_length=20)


class SubjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    code: str | None = Field(default=None, min_length=1, max_length=20)


CLASS_CONFLICTS = {
    "classes_name_key": "a class with this name already exists in this branch",
    "sections_name_key": "a section with this name already exists in this class",
    "sections_class_id_fkey": "class is in use",
}


async def _classes(
    db: CurrentTenantDB, access: Access, class_id: UUID | None = None, branch_id: UUID | None = None
) -> list[ClassOut]:
    s = db.session
    scope = scope_ids(access, VIEW)
    rows = (
        await s.execute(
            text(
                "SELECT id, branch_id, name, level_order FROM classes"
                " WHERE (CAST(:cid AS uuid) IS NULL OR id = :cid)"
                " AND (CAST(:bid AS uuid) IS NULL OR branch_id = :bid)"
                " AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
                " ORDER BY level_order, name, id"
            ),
            {"cid": class_id, "bid": branch_id, "scope": scope},
        )
    ).all()
    ids = [r.id for r in rows]
    sections = (
        await s.execute(
            text(
                "SELECT sec.id, sec.class_id, sec.name, sec.capacity, sec.class_teacher_id,"
                " st.name AS class_teacher_name,"
                " (SELECT count(*) FROM enrollments e JOIN academic_sessions a"
                "   ON a.id = e.session_id AND a.is_current"
                "  WHERE e.section_id = sec.id AND e.status = 'enrolled') AS student_count"
                " FROM sections sec LEFT JOIN staff st ON st.id = sec.class_teacher_id"
                " WHERE sec.class_id = ANY(:ids) ORDER BY sec.name, sec.id"
            ),
            {"ids": ids},
        )
    ).all()
    subjects = (
        await s.execute(
            text("SELECT class_id, subject_id FROM class_subjects WHERE class_id = ANY(:ids)"),
            {"ids": ids},
        )
    ).all()
    return [
        ClassOut(
            **r._asdict(),
            subject_ids=sorted(x.subject_id for x in subjects if x.class_id == r.id),
            sections=[SectionOut(**x._asdict()) for x in sections if x.class_id == r.id],
        )
        for r in rows
    ]


async def _class(db: CurrentTenantDB, access: Access, class_id: UUID) -> ClassOut:
    found = await _classes(db, access, class_id=class_id)
    if not found:
        raise not_found("class")
    return found[0]


async def _class_branch(db: CurrentTenantDB, access: Access, class_id: UUID, key: str) -> UUID:
    """The class's branch, or 404 when missing / outside the user's branches for `key`."""
    branch = (
        await db.session.execute(
            text("SELECT branch_id FROM classes WHERE id = :id"), {"id": class_id}
        )
    ).scalar_one_or_none()
    if branch is None:
        raise not_found("class")
    require_branch(access, key, branch, "class")
    return UUID(str(branch))


# ---------------------------------------------------------------- classes


@router.get("/classes", operation_id="listClasses")
async def list_classes(
    db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)], branch_id: UUID | None = None
) -> list[ClassOut]:
    return await _classes(db, access, branch_id=branch_id)


@router.post("/classes", status_code=201, operation_id="createClass")
async def create_class(
    body: ClassCreate, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> ClassOut:
    require_branch(access, MANAGE, body.branch_id, "branch")
    branch = (
        await db.session.execute(
            text("SELECT 1 FROM branches WHERE id = :id AND is_active"), {"id": body.branch_id}
        )
    ).first()
    if branch is None:
        raise not_found("branch")
    with conflicts(CLASS_CONFLICTS):
        new_id = (
            await db.session.execute(
                text(
                    "INSERT INTO classes (branch_id, name, level_order)"
                    " VALUES (:b, :n, :o) RETURNING id"
                ),
                {"b": body.branch_id, "n": body.name, "o": body.level_order},
            )
        ).scalar_one()
    return await _class(db, access, new_id)


@router.get("/classes/{class_id}", operation_id="getClass")
async def get_class(
    class_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> ClassOut:
    return await _class(db, access, class_id)


@router.patch("/classes/{class_id}", operation_id="updateClass")
async def update_class(
    class_id: UUID,
    body: ClassUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> ClassOut:
    await _class_branch(db, access, class_id, MANAGE)
    with conflicts(CLASS_CONFLICTS):
        await db.session.execute(
            text(
                "UPDATE classes SET name = coalesce(:n, name),"
                " level_order = coalesce(:o, level_order) WHERE id = :id"
            ),
            {"n": body.name, "o": body.level_order, "id": class_id},
        )
    return await _class(db, access, class_id)


@router.delete(
    "/classes/{class_id}",
    status_code=204,
    operation_id="deleteClass",
    dependencies=[SHORT_LOCK_WAIT],
)
async def delete_class(
    class_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> Response:
    await _class_branch(db, access, class_id, MANAGE)
    with conflicts({}, "class still has sections"):
        await db.session.execute(
            text("DELETE FROM class_subjects WHERE class_id = :id"), {"id": class_id}
        )
        await db.session.execute(text("DELETE FROM classes WHERE id = :id"), {"id": class_id})
    return Response(status_code=204)


@router.put("/classes/{class_id}/subjects", operation_id="setClassSubjects")
async def set_class_subjects(
    class_id: UUID,
    body: ClassSubjects,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> ClassOut:
    await _class_branch(db, access, class_id, MANAGE)
    wanted = sorted(set(body.subject_ids))
    known = (
        (
            await db.session.execute(
                text("SELECT id FROM subjects WHERE id = ANY(:ids)"), {"ids": wanted}
            )
        )
        .scalars()
        .all()
    )
    if len(known) != len(wanted):
        raise HTTPException(status_code=422, detail="unknown subject")
    await db.session.execute(
        text("DELETE FROM class_subjects WHERE class_id = :c AND NOT (subject_id = ANY(:keep))"),
        {"c": class_id, "keep": wanted},
    )
    for sid in wanted:
        await db.session.execute(
            text(
                "INSERT INTO class_subjects (class_id, subject_id) VALUES (:c, :s)"
                " ON CONFLICT DO NOTHING"
            ),
            {"c": class_id, "s": sid},
        )
    return await _class(db, access, class_id)


# ---------------------------------------------------------------- sections


async def _section_class(db: CurrentTenantDB, access: Access, section_id: UUID, key: str) -> UUID:
    class_id = (
        await db.session.execute(
            text("SELECT class_id FROM sections WHERE id = :id"), {"id": section_id}
        )
    ).scalar_one_or_none()
    if class_id is None:
        raise not_found("section")
    try:
        await _class_branch(db, access, class_id, key)
    except HTTPException:
        raise not_found("section") from None
    return UUID(str(class_id))


@router.get("/sections", operation_id="listSections")
async def list_sections(
    db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)], class_id: UUID | None = None
) -> list[SectionOut]:
    classes = await _classes(db, access, class_id=class_id)
    return [sec for c in classes for sec in c.sections]


@router.post("/sections", status_code=201, operation_id="createSection")
async def create_section(
    body: SectionCreate, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> SectionOut:
    await _class_branch(db, access, body.class_id, MANAGE)
    with conflicts(CLASS_CONFLICTS):
        new_id = (
            await db.session.execute(
                text(
                    "INSERT INTO sections (class_id, name, capacity) VALUES (:c, :n, :cap)"
                    " RETURNING id"
                ),
                {"c": body.class_id, "n": body.name, "cap": body.capacity},
            )
        ).scalar_one()
    return await _section(db, access, new_id)


async def _section(db: CurrentTenantDB, access: Access, section_id: UUID) -> SectionOut:
    class_id = await _section_class(db, access, section_id, VIEW)
    for sec in (await _class(db, access, class_id)).sections:
        if sec.id == section_id:
            return sec
    raise not_found("section")


@router.get("/sections/{section_id}", operation_id="getSection")
async def get_section(
    section_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> SectionOut:
    return await _section(db, access, section_id)


@router.patch(
    "/sections/{section_id}", operation_id="updateSection", dependencies=[SHORT_LOCK_WAIT]
)
async def update_section(
    section_id: UUID,
    body: SectionUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> SectionOut:
    await _section_class(db, access, section_id, MANAGE)
    with conflicts(CLASS_CONFLICTS):
        await db.session.execute(
            text(
                "UPDATE sections SET name = coalesce(:n, name),"
                " capacity = coalesce(:cap, capacity) WHERE id = :id"
            ),
            {"n": body.name, "cap": body.capacity, "id": section_id},
        )
    return await _section(db, access, section_id)


@router.delete(
    "/sections/{section_id}",
    status_code=204,
    operation_id="deleteSection",
    dependencies=[SHORT_LOCK_WAIT],
)
async def delete_section(
    section_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> Response:
    await _section_class(db, access, section_id, MANAGE)
    with conflicts({}, "section has enrolled students"):
        await db.session.execute(text("DELETE FROM sections WHERE id = :id"), {"id": section_id})
    return Response(status_code=204)


@router.put(
    "/sections/{section_id}/class-teacher",
    operation_id="setClassTeacher",
    dependencies=[SHORT_LOCK_WAIT],
)
async def set_class_teacher(
    section_id: UUID,
    body: ClassTeacher,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> SectionOut:
    class_id = await _section_class(db, access, section_id, MANAGE)
    if body.staff_id is not None:
        ok = (
            await db.session.execute(
                text(
                    "SELECT 1 FROM staff s JOIN classes c ON c.branch_id = s.branch_id"
                    " WHERE s.id = :s AND c.id = :c AND s.status = 'active'"
                ),
                {"s": body.staff_id, "c": class_id},
            )
        ).first()
        if ok is None:
            raise HTTPException(
                status_code=422, detail="class teacher must be active staff of the class's branch"
            )
    await db.session.execute(
        text("UPDATE sections SET class_teacher_id = :t WHERE id = :id"),
        {"t": body.staff_id, "id": section_id},
    )
    return await _section(db, access, section_id)


# ---------------------------------------------------------------- subjects

SUBJECT_CONFLICTS = {
    "subjects_name_key": "a subject with this name already exists",
    "subjects_code_key": "a subject with this code already exists",
}


@router.get("/subjects", operation_id="listSubjects")
async def list_subjects(db: CurrentTenantDB, _: Annotated[Access, guard(VIEW)]) -> list[Subject]:
    rows = await db.session.execute(text("SELECT id, name, code FROM subjects ORDER BY name, id"))
    return [Subject(**r._asdict()) for r in rows]


@router.post("/subjects", status_code=201, operation_id="createSubject")
async def create_subject(
    body: SubjectCreate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard(MANAGE, school_wide=True)],
) -> Subject:
    with conflicts(SUBJECT_CONFLICTS):
        row = (
            await db.session.execute(
                text("INSERT INTO subjects (name, code) VALUES (:n, :c) RETURNING id, name, code"),
                {"n": body.name, "c": body.code},
            )
        ).one()
    return Subject(**row._asdict())


@router.patch("/subjects/{subject_id}", operation_id="updateSubject")
async def update_subject(
    subject_id: UUID,
    body: SubjectUpdate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard(MANAGE, school_wide=True)],
) -> Subject:
    with conflicts(SUBJECT_CONFLICTS):
        row = (
            await db.session.execute(
                text(
                    "UPDATE subjects SET name = coalesce(:n, name), code = coalesce(:c, code)"
                    " WHERE id = :id RETURNING id, name, code"
                ),
                {"n": body.name, "c": body.code, "id": subject_id},
            )
        ).first()
    if row is None:
        raise not_found("subject")
    return Subject(**row._asdict())


@router.delete("/subjects/{subject_id}", status_code=204, operation_id="deleteSubject")
async def delete_subject(
    subject_id: UUID,
    db: CurrentTenantDB,
    _: Annotated[Access, guard(MANAGE, school_wide=True)],
) -> Response:
    exists = (
        await db.session.execute(text("SELECT 1 FROM subjects WHERE id = :id"), {"id": subject_id})
    ).first()
    if exists is None:
        raise not_found("subject")
    with conflicts({}, "subject is assigned to a class"):
        await db.session.execute(text("DELETE FROM subjects WHERE id = :id"), {"id": subject_id})
    return Response(status_code=204)
