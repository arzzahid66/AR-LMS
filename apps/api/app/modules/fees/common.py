"""Shared by the fees endpoints and the dev seed: scope, school date, numbering, and the one
query that computes a challan's paid / balance / status from its allocations (RULES R4.3)."""

from dataclasses import dataclass
from datetime import date
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import AfterValidator, BaseModel, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.rbac import Access, branch_in_scope
from app.core.schemas import ApiError

VIEW = "fees.view"
MANAGE = "fees.manage"
REVERSE = "fees.reverse"
WAIVE = "fees.waive"
APPROVE = "fees.approve"

MAX_AMOUNT = 10**11  # Rs 1 billion in paisa; also keeps sums exact in JavaScript


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it: 422 here, not a 500 from the database
        raise ValueError("must not contain a NUL character")
    return value


NoNul = AfterValidator(_no_nul)  # for every free-text input; adds nothing to the API schema

# Whole paisa only: strict, so 10.5, 1000.0 and "1000" are refused, never rounded.
Paisa = Annotated[int, Field(strict=True, ge=0, le=MAX_AMOUNT)]
Reason = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500), NoNul
]
Period = Annotated[str, StringConstraints(pattern=r"^[1-9][0-9]{3}-(0[1-9]|1[0-2])$")]
ChallanStatus = Literal["unpaid", "partial", "paid", "void"]

ERRORS: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied or module off"},
    404: {"model": ApiError, "description": "Not found (also outside your branches)"},
    409: {"model": ApiError, "description": "Conflict with the ledger or existing data"},
}

# The request's session, or the dev seed's connection.
Conn = AsyncSession | AsyncConnection


def conflict(detail: str) -> HTTPException:
    return HTTPException(status_code=409, detail=detail)


def scope_ids(access: Access, key: str) -> list[UUID] | None:
    """Branch ids where the user holds `key`; None = all branches."""
    ids = access.allowed_branch_ids(key)
    return None if ids is None else sorted(ids)


async def school_today(conn: Conn) -> date:
    today: date = (
        await conn.execute(
            text(
                "SELECT (now() AT TIME ZONE timezone)::date FROM tenants"
                " WHERE id = nullif(current_setting('app.tenant_id', true), '')::uuid"
            )
        )
    ).scalar_one()
    return today


@dataclass(frozen=True)
class Session:
    id: UUID
    starts_on: date
    ends_on: date


async def current_session(conn: Conn) -> Session:
    row = (
        await conn.execute(
            text("SELECT id, starts_on, ends_on FROM academic_sessions WHERE is_current")
        )
    ).first()
    if row is None:
        raise conflict("no current academic session is set")
    return Session(row.id, row.starts_on, row.ends_on)


async def next_number(conn: Conn, key: str, prefix: str) -> str:
    """Per-school challan / receipt number (row-locked counter)."""
    n = (
        await conn.execute(
            text(
                "INSERT INTO number_sequences (key, last_value) VALUES (:k, 1)"
                " ON CONFLICT (tenant_id, key)"
                " DO UPDATE SET last_value = number_sequences.last_value + 1"
                " RETURNING last_value"
            ),
            {"k": key},
        )
    ).scalar_one()
    return f"{prefix}-{n:06d}"


def guardian_phone(access: Access, branch_id: UUID, phone: str | None) -> str | None:
    """Same rule as the student records: full with students.manage in the branch, masked with
    students.view only, hidden otherwise."""
    if phone is None or branch_in_scope(access, "students.manage", branch_id):
        return phone
    if not branch_in_scope(access, "students.view", branch_id):
        return None
    return "*" * max(len(phone) - 3, 0) + phone[-3:]


class ChallanRow(BaseModel):
    id: UUID
    challan_no: str
    student_id: UUID
    admission_no: str
    student_name: str
    class_id: UUID
    class_name: str
    section_id: UUID
    section_name: str
    period: str
    issue_date: date
    due_date: date
    total_minor: int
    paid_minor: int
    balance_minor: int  # 0 for a void challan
    status: ChallanStatus
    overdue: bool  # past the due date with a balance


@dataclass(frozen=True)
class ChallanSet:
    items: list[ChallanRow]
    total: int  # matching rows, before paging
    total_minor: int  # sums over all matching rows, void ones excluded
    paid_minor: int
    balance_minor: int


_CHALLANS = (
    "SELECT x.*, count(*) OVER () AS n,"
    " coalesce(sum(x.total_minor) FILTER (WHERE x.status <> 'void') OVER (), 0) AS s_total,"
    " coalesce(sum(x.paid_minor) OVER (), 0) AS s_paid,"
    " coalesce(sum(x.balance_minor) OVER (), 0) AS s_balance"
    " FROM ("
    "  SELECT ch.id, ch.challan_no, ch.student_id, st.admission_no,"
    "   trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS student_name,"
    "   c.id AS class_id, c.name AS class_name, sec.id AS section_id, sec.name AS section_name,"
    "   c.level_order, ch.period, ch.issue_date, ch.due_date, ch.total_minor,"
    "   p.paid AS paid_minor,"
    "   CASE WHEN ch.voided_at IS NULL THEN ch.total_minor - p.paid ELSE 0 END AS balance_minor,"
    "   CASE WHEN ch.voided_at IS NOT NULL THEN 'void' WHEN p.paid >= ch.total_minor THEN 'paid'"
    "     WHEN p.paid > 0 THEN 'partial' ELSE 'unpaid' END AS status,"
    "   (ch.voided_at IS NULL AND p.paid < ch.total_minor AND ch.due_date < :today) AS overdue"
    "  FROM fee_challans ch"
    "  JOIN students st ON st.id = ch.student_id"
    "  JOIN sections sec ON sec.id = ch.section_id"
    "  JOIN classes c ON c.id = sec.class_id"
    "  CROSS JOIN LATERAL (SELECT coalesce(sum(a.amount_minor), 0)::bigint AS paid"
    "    FROM payment_allocations a WHERE a.challan_id = ch.id) p"
    "  WHERE (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
    "   AND (CAST(:id AS uuid) IS NULL OR ch.id = :id)"
    "   AND (CAST(:live AS boolean) IS NULL OR ch.voided_at IS NULL)"  # leave void ones out
    "   AND (CAST(:student AS uuid) IS NULL OR ch.student_id = :student)"
    "   AND (CAST(:period AS text) IS NULL OR ch.period = :period)"
    "   AND (CAST(:cls AS uuid) IS NULL OR c.id = :cls)"
    "   AND (CAST(:sec AS uuid) IS NULL OR sec.id = :sec)"
    "   AND (CAST(:session AS uuid) IS NULL OR ch.session_id = :session)"
    "   AND (CAST(:q AS text) IS NULL OR ch.challan_no ILIKE :q OR st.admission_no ILIKE :q"
    "     OR (st.first_name || ' ' || coalesce(st.last_name, '')) ILIKE :q)"
    " ) x"
    " WHERE (CAST(:status AS text) IS NULL OR x.status = :status)"
    "  AND (CAST(:overdue AS boolean) IS NULL OR x.overdue = :overdue)"
    " ORDER BY x.period DESC, x.level_order, x.class_name, x.section_name, x.student_name,"
    "  x.challan_no"
    " LIMIT :lim OFFSET :off"
)


async def challans(
    conn: Conn,
    today: date,
    scope: list[UUID] | None,
    *,
    limit: int | None = None,
    offset: int = 0,
    **filters: Any,
) -> ChallanSet:
    """Challans with computed paid/balance/status. `scope` = branches of the student."""
    params: dict[str, Any] = dict.fromkeys(
        ("id", "student", "period", "cls", "sec", "session", "q", "status", "overdue", "live")
    )
    params.update(filters, today=today, scope=scope, lim=limit, off=offset)
    rows = (await conn.execute(text(_CHALLANS), params)).all()
    first = rows[0] if rows else None
    return ChallanSet(
        items=[ChallanRow.model_validate(r, from_attributes=True) for r in rows],
        total=first.n if first else 0,
        total_minor=int(first.s_total) if first else 0,
        paid_minor=int(first.s_paid) if first else 0,
        balance_minor=int(first.s_balance) if first else 0,
    )
