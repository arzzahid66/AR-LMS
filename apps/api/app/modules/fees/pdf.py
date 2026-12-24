"""PDF challans: one student, a whole class, and a family slip (RULES R4, R5.4, R6).

Read-only. Figures come from the same functions as the challan screens; this file only picks
what to print. The database transaction is closed before rendering, so a slow PDF never holds a
pooled connection. No guardian phone or CNIC is read.
"""

import re
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import text

from app.core.config import get_settings
from app.core.rbac import Access, guard, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.fees import pdf_render
from app.modules.fees.challans import ChallanDetail, challan_detail
from app.modules.fees.common import ERRORS, VIEW, Period, challans, school_today, scope_ids

MAX_CLASS_PAGES = 100
MAX_FAMILY = 20

PDF_RESPONSES: dict[int | str, dict[str, Any]] = {
    **ERRORS,
    200: {"content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}}},
    503: {"model": ApiError, "description": "PDF rendering is busy or not available"},
}

router = APIRouter(tags=["fees"], responses=PDF_RESPONSES)

_HEX = re.compile(r"#[0-9a-fA-F]{6}")


@dataclass(frozen=True)
class School:
    name: str
    logo_path: str | None
    color: str
    text_color: str


@dataclass(frozen=True)
class Branch:
    name: str
    address: str | None


@dataclass(frozen=True)
class Slip:
    challan: ChallanDetail
    branch: Branch
    payable_minor: int | None  # None on a void challan: nothing may be collected against it


@dataclass(frozen=True)
class Child:
    name: str
    admission_no: str
    class_label: str
    left: bool  # no longer a student of the school, but still listed because money is owed
    open: list[Any]  # ChallanRow with a balance, oldest month first
    subtotal_minor: int


def _color(value: str | None, fallback: str) -> str:
    """Goes into the stylesheet, so only a plain hex colour gets through."""
    return value if value and _HEX.fullmatch(value) else fallback


async def _school(db: CurrentTenantDB) -> School:
    row = (
        await db.session.execute(
            text(
                "SELECT t.name, b.logo_key, b.primary_color, b.primary_foreground_color"
                " FROM tenants t LEFT JOIN tenant_branding b ON b.tenant_id = t.id"
            )
        )
    ).one()
    return School(
        row.name,
        row.logo_key,
        _color(row.primary_color, "#1f2937"),
        _color(row.primary_foreground_color, "#ffffff"),
    )


async def _branches(db: CurrentTenantDB, student_ids: list[UUID]) -> dict[UUID, Branch]:
    rows = await db.session.execute(
        text(
            "SELECT st.id, b.name, b.address FROM students st"
            " JOIN branches b ON b.id = st.branch_id WHERE st.id = ANY(:ids)"
        ),
        {"ids": student_ids},
    )
    return {r.id: Branch(r.name, r.address) for r in rows}


def _slip(challan: ChallanDetail, branch: Branch) -> Slip:
    payable = challan.balance_minor + challan.previous_balance_minor
    return Slip(challan, branch, None if challan.status == "void" else payable)


def _file_name(*parts: str) -> str:
    words = (re.sub(r"[^A-Za-z0-9]+", "-", p).strip("-") for p in parts)
    return "-".join(w for w in words if w)[:100] + ".pdf"


def _place(lane: pdf_render.Lane) -> Callable[..., AsyncIterator[pdf_render.Ticket]]:
    """Dependency: the school's place in the render queue, taken before the database work."""

    async def place(db: CurrentTenantDB) -> AsyncIterator[pdf_render.Ticket]:
        with pdf_render.ticket(lane, db.tenant_id) as held:
            yield held

    return place


SinglePlace = Annotated[pdf_render.Ticket, Depends(_place(pdf_render.SINGLE), scope="function")]
ClassPlace = Annotated[pdf_render.Ticket, Depends(_place(pdf_render.BULK), scope="function")]


async def _pdf(
    db: CurrentTenantDB,
    place: pdf_render.Ticket,
    template: str,
    school: School,
    context: dict[str, Any],
    name: str,
) -> Response:
    """Ends the request's transaction first: nothing below touches the database."""
    today = await school_today(db.session)
    await db.session.commit()
    logo = await pdf_render.fetch_logo(get_settings().logo_base_url, school.logo_path)
    context = {**context, "school": school, "today": today}
    body = await pdf_render.render(place, template, context, logo)
    return Response(
        body,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{name}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/challans/pdf", operation_id="getClassChallansPdf", response_class=Response)
async def class_challans_pdf(
    class_id: UUID,
    period: Period,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    place: ClassPlace,  # after the guard: no permission, no place
    section_id: UUID | None = None,
) -> Response:
    """Every non-void challan of a class or section for a month, in roll order, one page each."""
    scope = scope_ids(access, VIEW)
    found = (
        await db.session.execute(
            text(
                "SELECT c.name, (SELECT s.name FROM sections s"
                "   WHERE s.id = :sec AND s.class_id = c.id) AS section"
                " FROM classes c WHERE c.id = :c"
                " AND (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
            ),
            {"c": class_id, "sec": section_id, "scope": scope},
        )
    ).first()
    if found is None or (section_id and found.section is None):
        raise not_found("class")
    today = await school_today(db.session)
    rows = (
        await challans(db.session, today, scope, period=period, cls=class_id, sec=section_id)
    ).items
    rows = [r for r in rows if r.status != "void"]
    if not rows:
        raise not_found("challans for this month")
    if len(rows) > MAX_CLASS_PAGES:
        raise HTTPException(
            status_code=422,
            detail=f"more than {MAX_CLASS_PAGES} challans; print one section at a time",
        )
    rolls = {
        r.id: r.roll_no
        for r in await db.session.execute(
            text(
                "SELECT ch.id, e.roll_no FROM fee_challans ch JOIN enrollments e"
                " ON e.student_id = ch.student_id AND e.session_id = ch.session_id"
                " WHERE ch.id = ANY(:ids)"
            ),
            {"ids": [r.id for r in rows]},
        )
    }
    rows.sort(
        key=lambda r: (
            r.section_name,
            rolls.get(r.id) is None,
            rolls.get(r.id) or 0,
            r.student_name,
            r.challan_no,
        )
    )
    branches = await _branches(db, [r.student_id for r in rows])
    slips = [
        _slip(await challan_detail(db, access, VIEW, r.id), branches[r.student_id]) for r in rows
    ]
    return await _pdf(
        db,
        place,
        "challan.html",
        await _school(db),
        {"slips": slips},
        _file_name("challans", period, found.name, found.section or ""),
    )


@router.get("/challans/{challan_id}/pdf", operation_id="getChallanPdf", response_class=Response)
async def challan_pdf(
    challan_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    place: SinglePlace,
) -> Response:
    """A4 landscape: bank, school and parent copy."""
    challan = await challan_detail(db, access, VIEW, challan_id)
    branch = (await _branches(db, [challan.student_id]))[challan.student_id]
    return await _pdf(
        db,
        place,
        "challan.html",
        await _school(db),
        {"slips": [_slip(challan, branch)]},
        _file_name("challan", challan.challan_no),
    )


@router.get(
    "/students/{student_id}/family-slip/pdf",
    operation_id="getFamilySlipPdf",
    response_class=Response,
)
async def family_slip_pdf(
    student_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    place: SinglePlace,
) -> Response:
    """The open challans of the student and their brothers and sisters in the caller's
    branches. A printout only: money is still collected student by student."""
    scope = scope_ids(access, VIEW)
    members = (
        await db.session.execute(
            text(
                "SELECT st.id, st.admission_no, st.status, st.branch_id,"
                " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS name,"
                " concat_ws(' - ', c.name, sec.name) AS class_label"
                " FROM students me JOIN students st ON st.family_id = me.family_id"
                " LEFT JOIN academic_sessions cur ON cur.is_current"
                " LEFT JOIN enrollments e ON e.student_id = st.id AND e.session_id = cur.id"
                "   AND e.status = 'enrolled'"
                " LEFT JOIN sections sec ON sec.id = e.section_id"
                " LEFT JOIN classes c ON c.id = sec.class_id"
                " WHERE me.id = :id"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR me.branch_id = ANY(:scope))"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
                " ORDER BY c.level_order, name, st.admission_no"
            ),
            {"id": student_id, "scope": scope},
        )
    ).all()
    mine = next((m for m in members if m.id == student_id), None)
    if mine is None:
        raise not_found("student")
    today = await school_today(db.session)
    children: list[Child] = []
    for m in members:
        rows = (await challans(db.session, today, scope, student=m.id)).items
        owed = sorted(
            (r for r in rows if r.balance_minor > 0), key=lambda r: (r.period, r.challan_no)
        )
        if owed or m.status == "active" or m.id == student_id:
            total = sum(r.balance_minor for r in owed)
            left = m.status != "active"
            children.append(Child(m.name, m.admission_no, m.class_label, left, owed, total))
    if len(children) > MAX_FAMILY:
        raise HTTPException(status_code=422, detail="too many students in this family to print")
    branch = (await _branches(db, [student_id]))[student_id]
    return await _pdf(
        db,
        place,
        "family.html",
        await _school(db),
        {
            "branch": branch,
            "children": children,
            "total_minor": sum(c.subtotal_minor for c in children),
        },
        _file_name("family-slip", mine.admission_no),
    )
