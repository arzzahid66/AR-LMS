"""The parent's view of a child's fees (read only; app.core.parents decides whose).

Figures come from the queries of the office screens: the amount due is the collect page's
balance. Voided challans do not exist here. No discount, void or reversal reason, no staff and
no bank reference is returned. A reversed payment stays listed, marked; its reversing entry is
not listed on its own.
"""

from collections.abc import AsyncIterator
from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core.parents import MyChild, no_store
from app.core.rbac import not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.fees import pdf_render
from app.modules.fees.challans import ChallanDetail, detail_in
from app.modules.fees.common import ChallanStatus, challans, school_today
from app.modules.fees.payments import Method, student_balance
from app.modules.fees.pdf import PDF_RESPONSES, _branches, _file_name, _pdf, _school, _slip

router = APIRouter(
    tags=["parent"],
    dependencies=[Depends(no_store)],
    responses={
        403: {"model": ApiError, "description": "Not a parent, or off"},
        404: {"model": ApiError, "description": "Not your child, or no such challan"},
    },
)

PageNo = Annotated[int, Query(ge=1, le=1000)]
PageSize = Annotated[int, Query(ge=1, le=50)]


class ParentFees(BaseModel):
    today: date
    due_minor: int  # everything still owed, months not yet due included
    overdue_minor: int  # of that, past the due date
    next_due_date: date | None  # earliest due date from today on with something left to pay


class ParentChallan(BaseModel):
    id: UUID
    challan_no: str
    period: str
    issue_date: date
    due_date: date
    total_minor: int
    paid_minor: int
    balance_minor: int
    status: ChallanStatus  # never "void" here
    overdue: bool


class ParentChallanPage(BaseModel):
    items: list[ParentChallan]
    total: int
    page: int
    page_size: int


class ParentChallanItem(BaseModel):
    description: str
    amount_minor: int  # negative on a discount line
    is_discount: bool


class ParentPreviousLine(BaseModel):
    challan_id: UUID
    challan_no: str
    period: str
    balance_minor: int  # still owed now


class ParentPayment(BaseModel):
    receipt_no: str
    received_at: datetime
    method: Method
    amount_minor: int
    reversed: bool  # the money does not count


class ParentPaymentPage(BaseModel):
    items: list[ParentPayment]
    total: int
    page: int
    page_size: int


class ParentChallanDetail(ParentChallan):
    items: list[ParentChallanItem]
    previous_balance_minor: int  # earlier months still unpaid (not part of total_minor)
    previous_balances: list[ParentPreviousLine]
    payable_minor: int  # balance_minor + previous_balance_minor, as printed on the PDF
    payments: list[ParentPayment]  # what was paid into this challan, newest first


async def _payments(
    db: CurrentTenantDB,
    student_id: UUID,
    *,
    challan_id: UUID | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> tuple[list[ParentPayment], int]:
    """Payments newest first; with `challan_id` only those into it, and only that part."""
    rows = (
        await db.session.execute(
            text(
                "SELECT p.receipt_no, p.received_at, p.method,"
                " coalesce(a.amount_minor, p.amount_minor) AS amount_minor,"
                " EXISTS (SELECT 1 FROM payments r WHERE r.reverses_payment_id = p.id)"
                "   AS reversed, count(*) OVER () AS n"
                " FROM payments p LEFT JOIN payment_allocations a"
                "   ON a.payment_id = p.id AND a.challan_id = :ch"
                " WHERE p.student_id = :s AND p.reverses_payment_id IS NULL"
                "   AND (CAST(:ch AS uuid) IS NULL OR a.payment_id IS NOT NULL)"
                " ORDER BY p.received_at DESC, p.id DESC LIMIT :lim OFFSET :off"
            ),
            {"s": student_id, "ch": challan_id, "lim": limit, "off": offset},
        )
    ).all()
    items = [ParentPayment.model_validate(r, from_attributes=True) for r in rows]
    return items, rows[0].n if rows else 0


async def _challan(db: CurrentTenantDB, student_id: UUID, challan_id: UUID) -> ChallanDetail:
    """404 for another student's challan and for a voided one."""
    found = await detail_in(db, None, challan_id)
    if found.student_id != student_id or found.status == "void":
        raise not_found("challan")
    return found


@router.get("/children/{student_id}/fees", operation_id="getMyChildFees")
async def get_my_child_fees(student_id: MyChild, db: CurrentTenantDB) -> ParentFees:
    today = await school_today(db.session)
    found = await challans(db.session, today, None, student=student_id, live=True)
    upcoming = [c.due_date for c in found.items if c.balance_minor > 0 and not c.overdue]
    return ParentFees(
        today=today,
        due_minor=await student_balance(db, student_id),
        overdue_minor=sum(c.balance_minor for c in found.items if c.overdue),
        next_due_date=min(upcoming, default=None),
    )


@router.get("/children/{student_id}/challans", operation_id="listMyChildChallans")
async def list_my_child_challans(
    student_id: MyChild, db: CurrentTenantDB, page: PageNo = 1, page_size: PageSize = 24
) -> ParentChallanPage:
    """Open and past challans, newest month first."""
    found = await challans(
        db.session,
        await school_today(db.session),
        None,
        student=student_id,
        live=True,
        limit=page_size,
        offset=(page - 1) * page_size,
    )
    return ParentChallanPage(
        items=[ParentChallan.model_validate(c, from_attributes=True) for c in found.items],
        total=found.total,
        page=page,
        page_size=page_size,
    )


@router.get("/children/{student_id}/challans/{challan_id}", operation_id="getMyChildChallan")
async def get_my_child_challan(
    student_id: MyChild, challan_id: UUID, db: CurrentTenantDB
) -> ParentChallanDetail:
    detail = await _challan(db, student_id, challan_id)
    today = await school_today(db.session)
    all_of_child = await challans(db.session, today, None, student=student_id, live=True)
    previous = sorted(
        (c for c in all_of_child.items if c.period < detail.period and c.balance_minor > 0),
        key=lambda c: (c.period, c.challan_no),
    )
    payments, _ = await _payments(db, student_id, challan_id=challan_id)
    return ParentChallanDetail(
        **ParentChallan.model_validate(detail, from_attributes=True).model_dump(),
        items=[
            ParentChallanItem(
                description=i.description,
                amount_minor=i.amount_minor,
                is_discount=i.adjustment_id is not None,
            )
            for i in detail.items
        ],
        previous_balance_minor=detail.previous_balance_minor,
        previous_balances=[
            ParentPreviousLine(
                challan_id=c.id,
                challan_no=c.challan_no,
                period=c.period,
                balance_minor=c.balance_minor,
            )
            for c in previous
        ],
        payable_minor=detail.balance_minor + detail.previous_balance_minor,
        payments=payments,
    )


@router.get("/children/{student_id}/payments", operation_id="listMyChildPayments")
async def list_my_child_payments(
    student_id: MyChild, db: CurrentTenantDB, page: PageNo = 1, page_size: PageSize = 20
) -> ParentPaymentPage:
    items, total = await _payments(db, student_id, limit=page_size, offset=(page - 1) * page_size)
    if not items and page > 1:  # past the end: the count comes with the rows
        total = (await _payments(db, student_id, limit=1))[1]
    return ParentPaymentPage(items=items, total=total, page=page, page_size=page_size)


_printing: set[UUID] = set()  # parents with a PDF being made (per process, like the lanes)


async def _place(db: CurrentTenantDB, _: MyChild) -> AsyncIterator[pdf_render.Ticket]:
    """One PDF at a time per parent, and a place in the parents' own render lane."""
    assert db.user_id is not None  # noqa: S101 (MyChild authenticated the parent)
    if db.user_id in _printing:
        raise HTTPException(status_code=429, detail=pdf_render.BUSY, headers={"Retry-After": "5"})
    _printing.add(db.user_id)
    try:
        with pdf_render.ticket(pdf_render.PARENT, db.tenant_id) as held:
            yield held
    finally:
        _printing.discard(db.user_id)


@router.get(
    "/children/{student_id}/challans/{challan_id}/pdf",
    operation_id="getMyChildChallanPdf",
    response_class=Response,
    responses={
        **{k: PDF_RESPONSES[k] for k in (200, 503)},
        429: {"model": ApiError, "description": "Your previous PDF is still being made"},
    },
)
async def get_my_child_challan_pdf(
    student_id: MyChild,
    challan_id: UUID,
    db: CurrentTenantDB,
    place: Annotated[pdf_render.Ticket, Depends(_place, scope="function")],
) -> Response:
    """The same challan the office prints."""
    detail = await _challan(db, student_id, challan_id)
    branch = (await _branches(db, [student_id]))[student_id]
    return await _pdf(
        db,
        place,
        "challan.html",
        await _school(db),
        {"slips": [_slip(detail, branch)]},
        _file_name("challan", detail.challan_no),
    )
