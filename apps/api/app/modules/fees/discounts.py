"""Student discounts with approval (RULES R4.4), and how they apply to a new challan.

A discount's terms never change: end it and ask for a new one. Within the school's limit it is
approved at once; above it someone else with fees.approve decides. Issued challans are never
touched. The database enforces the transitions, maker-checker and overlaps (migrations 0013,
0014). Whoever last changed the limit never gets an automatic approval.
"""

from datetime import datetime
from typing import Annotated, Any, Literal, Self
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.fees.common import (
    APPROVE,
    ERRORS,
    MAX_AMOUNT,
    VIEW,
    WAIVE,
    Conn,
    Period,
    Reason,
    conflict,
    scope_ids,
)

router = APIRouter(tags=["fees"], responses=ERRORS)

DiscountType = Literal["percent", "fixed", "waiver"]
DiscountStatus = Literal["pending", "approved", "rejected", "ended"]


class DiscountCreate(BaseModel):
    student_id: UUID
    fee_head_id: UUID
    type: DiscountType
    # percent: whole percent 1-100; fixed: paisa per challan; waiver: leave out
    value: Annotated[int, Field(strict=True, gt=0, le=MAX_AMOUNT)] | None = None
    first_period: Period
    last_period: Period
    reason: Reason

    @model_validator(mode="after")
    def _check(self) -> Self:
        if (self.value is None) != (self.type == "waiver"):
            raise ValueError("a waiver has no value; percent and fixed need one")
        if self.type == "percent" and self.value is not None and self.value > 100:
            raise ValueError("a percentage is at most 100")
        if self.first_period > self.last_period:
            raise ValueError("the last month is before the first month")
        return self


class DiscountReason(BaseModel):
    reason: Reason


class Discount(BaseModel):
    id: UUID
    student_id: UUID
    admission_no: str
    student_name: str
    class_name: str | None
    section_name: str | None
    fee_head_id: UUID
    fee_head_name: str
    type: DiscountType
    value: int | None
    first_period: str
    last_period: str
    # the three reasons are None without fees.waive or fees.approve in the student's branch
    reason: str | None
    status: DiscountStatus
    requested_by_name: str
    requested_at: datetime
    decided_by_name: str | None  # None with status approved = within the limit, automatic
    decided_at: datetime | None
    decision_reason: str | None
    ended_by_name: str | None
    ended_at: datetime | None
    end_reason: str | None
    class_fee_minor: int | None  # the student's current class fee for this head
    # A fixed discount approved automatically that is now above the limit: challans with this
    # head are not issued until it is ended (and asked for again, for approval).
    held: bool
    is_own: bool  # the caller asked for it
    can_decide: bool
    can_end: bool


class DiscountPage(BaseModel):
    items: list[Discount]
    total: int
    page: int
    page_size: int
    pending_count: int  # waiting for approval in the caller's branches, whatever the filter


class DiscountSettings(BaseModel):
    limit_pct: int  # up to this percent of the class fee needs no approval
    can_edit: bool
    # the caller's own requests within the limit are approved at once
    own_auto_approval: bool


class DiscountSettingsSave(BaseModel):
    limit_pct: Annotated[int, Field(strict=True, ge=0, le=100)]


# a database refusal because the class fee or the limit moved under a running request
FEES_CHANGED = "fees changed, try again"


# ---------------------------------------------------------------- applying (challan generation)


def amount_off(kind: str, value: int | None, charge: int) -> int:
    """Paisa taken off a charge. Percent rounds down; never more than the charge."""
    if value is None:
        return charge
    return charge * value // 100 if kind == "percent" else min(value, charge)


async def applicable(
    conn: Conn, student_ids: list[UUID], head_ids: list[UUID], period: str, *, lock: bool = False
) -> list[Any]:
    """Approved discounts for these students, heads and month. `held` = must not be applied.
    `lock` keeps them from being ended until the challans are written."""
    query = (
        "SELECT a.id, a.student_id, a.fee_head_id, a.type, a.value,"
        " a.type = 'fixed' AND a.decided_by IS NULL AND NOT"
        "   fee_discount_within_limit(a.student_id, a.fee_head_id, a.type, a.value) AS held"
        " FROM student_fee_adjustments a"
        " WHERE a.status = 'approved' AND a.student_id = ANY(:students)"
        " AND a.fee_head_id = ANY(:heads)"
        " AND :period BETWEEN a.first_period AND a.last_period"
        " ORDER BY a.id"
    )
    if lock:
        query += " FOR SHARE OF a"
    params = {"students": student_ids, "heads": head_ids, "period": period}
    return list((await conn.execute(text(query), params)).all())


# ---------------------------------------------------------------- endpoints

_LIST = (
    "SELECT count(*) OVER () AS n, a.id, a.student_id, st.admission_no, st.branch_id,"
    " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS student_name,"
    " c.name AS class_name, sec.name AS section_name, a.fee_head_id, h.name AS fee_head_name,"
    " a.type, a.value, a.first_period, a.last_period, a.reason, a.status, a.requested_by,"
    " coalesce(rs.name, ru.username) AS requested_by_name, a.requested_at,"
    " coalesce(ds.name, du.username) AS decided_by_name, a.decided_at, a.decision_reason,"
    " coalesce(es.name, eu.username) AS ended_by_name, a.ended_at, a.end_reason,"
    " f.amount_minor AS class_fee_minor,"
    " a.status = 'approved' AND a.type = 'fixed' AND a.decided_by IS NULL AND NOT"
    "   fee_discount_within_limit(a.student_id, a.fee_head_id, a.type, a.value) AS held"
    " FROM student_fee_adjustments a"
    " JOIN students st ON st.id = a.student_id"
    " JOIN fee_heads h ON h.id = a.fee_head_id"
    " JOIN users ru ON ru.id = a.requested_by"
    " LEFT JOIN staff rs ON rs.user_id = a.requested_by"
    " LEFT JOIN users du ON du.id = a.decided_by"
    " LEFT JOIN staff ds ON ds.user_id = a.decided_by"
    " LEFT JOIN users eu ON eu.id = a.ended_by"
    " LEFT JOIN staff es ON es.user_id = a.ended_by"
    " LEFT JOIN academic_sessions cur ON cur.is_current"
    " LEFT JOIN enrollments e ON e.student_id = st.id AND e.session_id = cur.id"
    "   AND e.status = 'enrolled'"
    " LEFT JOIN sections sec ON sec.id = e.section_id"
    " LEFT JOIN classes c ON c.id = sec.class_id"
    " LEFT JOIN fee_structures f ON f.session_id = cur.id AND f.class_id = c.id"
    "   AND f.fee_head_id = a.fee_head_id"
    " WHERE (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
    "  AND (CAST(:id AS uuid) IS NULL OR a.id = :id)"
    "  AND (CAST(:student AS uuid) IS NULL OR a.student_id = :student)"
    "  AND (CAST(:status AS text) IS NULL OR a.status = :status)"
    " ORDER BY a.requested_at DESC, a.id DESC LIMIT :lim OFFSET :off"
)


def _hide_reasons(access: Access, branch_id: UUID, row: dict[str, Any]) -> dict[str, Any]:
    """Why a family gets a discount is private (RULES R11.2): everyone else sees the amount."""
    if not any(branch_in_scope(access, key, branch_id) for key in (WAIVE, APPROVE)):
        row.update(reason=None, decision_reason=None, end_reason=None)
    return row


async def _find(
    db: CurrentTenantDB,
    access: Access,
    scope: list[UUID] | None,
    *,
    limit: int | None = None,
    offset: int = 0,
    **filters: Any,
) -> tuple[list[Discount], int]:
    params: dict[str, Any] = dict.fromkeys(("id", "student", "status"))
    params.update(filters, scope=scope, lim=limit, off=offset)
    rows = (await db.session.execute(text(_LIST), params)).all()
    items = [
        Discount(
            **_hide_reasons(access, r.branch_id, r._asdict()),
            is_own=r.requested_by == access.user_id,
            can_decide=r.status == "pending"
            and r.requested_by != access.user_id
            and branch_in_scope(access, APPROVE, r.branch_id),
            can_end=r.status in ("pending", "approved")
            and branch_in_scope(access, WAIVE, r.branch_id),
        )
        for r in rows
    ]
    return items, rows[0].n if rows else 0


async def _one(db: CurrentTenantDB, access: Access, key: str, discount_id: UUID) -> Discount:
    items, _ = await _find(db, access, scope_ids(access, key), id=discount_id)
    if not items:  # unknown, another school's, or outside the caller's branches
        raise not_found("discount")
    return items[0]


@router.get("/discounts", operation_id="listDiscounts")
async def list_discounts(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    status: DiscountStatus | None = None,
    student_id: UUID | None = None,
    page: Annotated[int, Query(ge=1, le=10000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> DiscountPage:
    scope = scope_ids(access, VIEW)
    items, total = await _find(
        db,
        access,
        scope,
        limit=page_size,
        offset=(page - 1) * page_size,
        status=status,
        student=student_id,
    )
    _, pending = await _find(db, access, scope, limit=1, status="pending")
    return DiscountPage(
        items=items, total=total, page=page, page_size=page_size, pending_count=pending
    )


@router.post("/discounts", status_code=201, operation_id="createDiscount")
async def create_discount(
    body: DiscountCreate, db: CurrentTenantDB, access: Annotated[Access, guard(WAIVE)]
) -> Discount:
    """`approved` if within the school's limit, else `pending`. 409 if the months overlap
    another pending or approved discount of the same student and head."""
    found = (
        await db.session.execute(
            text(
                "SELECT 1 FROM students WHERE id = :id"
                " AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
            ),
            {"id": body.student_id, "scope": scope_ids(access, WAIVE)},
        )
    ).first()
    if found is None:
        raise not_found("student")
    head = await db.session.execute(
        text("SELECT 1 FROM fee_heads WHERE id = :id"), {"id": body.fee_head_id}
    )
    if head.first() is None:
        raise not_found("fee head")
    try:
        new_id: UUID = (
            await db.session.execute(
                text(
                    "INSERT INTO student_fee_adjustments (student_id, fee_head_id, type, value,"
                    " first_period, last_period, reason, status, requested_by, requested_at)"
                    " VALUES (:student_id, :fee_head_id, :type, :value, :first_period,"
                    " :last_period, :reason, CASE WHEN fee_discount_within_limit("
                    "   :student_id, :fee_head_id, :type, :value)"
                    "  AND NOT EXISTS (SELECT 1 FROM fee_settings WHERE updated_by = :by)"
                    " THEN 'approved' ELSE 'pending' END, :by, now()) RETURNING id"
                ),
                {**body.model_dump(), "by": access.user_id},
            )
        ).scalar_one()
    except IntegrityError as exc:
        if "another discount covers" in str(exc.orig):
            raise conflict("another discount of this fee head already covers these months") from exc
        if "fee_discount:" in str(exc.orig):  # the limit or class fee changed meanwhile
            raise conflict(FEES_CHANGED) from exc
        raise
    return await _one(db, access, WAIVE, new_id)


async def _change(
    db: CurrentTenantDB,
    access: Access,
    key: str,
    discount_id: UUID,
    to: DiscountStatus,
    reason: str,
) -> Discount:
    await _one(db, access, key, discount_id)  # 404 first
    row = (
        await db.session.execute(
            text(
                "SELECT status, requested_by FROM student_fee_adjustments WHERE id = :id FOR UPDATE"
            ),
            {"id": discount_id},
        )
    ).one()
    params = {"id": discount_id, "to": to, "r": reason, "by": access.user_id}
    if to == "ended":
        if row.status not in ("pending", "approved"):
            raise conflict(f"a discount that is {row.status} cannot be ended")
        await db.session.execute(
            text(
                "UPDATE student_fee_adjustments SET status = :to, end_reason = :r,"
                " ended_by = :by, ended_at = now() WHERE id = :id"
            ),
            params,
        )
    else:
        if row.status != "pending":
            raise conflict(f"this discount is already {row.status}")
        if row.requested_by == access.user_id:
            raise HTTPException(status_code=403, detail="you cannot decide your own request")
        await db.session.execute(
            text(
                "UPDATE student_fee_adjustments SET status = :to, decision_reason = :r,"
                " decided_by = :by, decided_at = now() WHERE id = :id"
            ),
            params,
        )
    return await _one(db, access, key, discount_id)


@router.post("/discounts/{discount_id}/approve", operation_id="approveDiscount")
async def approve_discount(
    discount_id: UUID,
    body: DiscountReason,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(APPROVE)],
) -> Discount:
    return await _change(db, access, APPROVE, discount_id, "approved", body.reason)


@router.post("/discounts/{discount_id}/reject", operation_id="rejectDiscount")
async def reject_discount(
    discount_id: UUID,
    body: DiscountReason,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(APPROVE)],
) -> Discount:
    return await _change(db, access, APPROVE, discount_id, "rejected", body.reason)


@router.post("/discounts/{discount_id}/end", operation_id="endDiscount")
async def end_discount(
    discount_id: UUID,
    body: DiscountReason,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(WAIVE)],
) -> Discount:
    """Stops it for challans issued from now on (also withdraws a pending request)."""
    return await _change(db, access, WAIVE, discount_id, "ended", body.reason)


async def _settings(db: CurrentTenantDB, access: Access) -> DiscountSettings:
    row = (
        await db.session.execute(
            text(
                "SELECT coalesce(max(discount_limit_pct), 0) AS limit_pct,"
                " coalesce(bool_or(updated_by = :me), false) AS set_by_me FROM fee_settings"
            ),
            {"me": access.user_id},
        )
    ).one()
    return DiscountSettings(
        limit_pct=row.limit_pct,
        can_edit=access.has_global(APPROVE),
        own_auto_approval=row.limit_pct > 0 and not row.set_by_me,
    )


@router.get("/discount-settings", operation_id="getDiscountSettings")
async def get_discount_settings(
    db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> DiscountSettings:
    return await _settings(db, access)


@router.put("/discount-settings", operation_id="saveDiscountSettings")
async def save_discount_settings(
    body: DiscountSettingsSave,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(APPROVE, school_wide=True)],
) -> DiscountSettings:
    await db.session.execute(
        text(
            "INSERT INTO fee_settings (discount_limit_pct) VALUES (:pct)"
            " ON CONFLICT (tenant_id) DO UPDATE SET discount_limit_pct = excluded."
            "discount_limit_pct WHERE fee_settings.discount_limit_pct"
            " <> excluded.discount_limit_pct"
        ),
        {"pct": body.limit_pct},
    )
    return await _settings(db, access)
