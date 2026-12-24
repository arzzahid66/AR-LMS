"""The nightly fee integrity check (RULES R4.6, DB-ARCHITECTURE §6.7) and its latest result.

It re-adds what the ledger triggers (migrations 0010-0014) enforce when rows are written, to
catch anything that got past them (manual SQL, a bad migration, a restore). It only reads the
ledger and never repairs it. Each school is checked as fss_app in its own tenant context. All
reading is in one REPEATABLE READ transaction: a single snapshot, so money moving meanwhile
cannot cause a false alarm, and no row is locked. The result is written in a second, read
committed transaction, so a challan voided meanwhile cannot make that write fail.
"""

import json
import logging
import random
from collections import Counter
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.config import FEE_CHECK_STALE_HOURS
from app.core.rbac import Access, guard
from app.core.tenancy import CurrentTenantDB, set_job_context
from app.modules.fees.common import ERRORS, VIEW

logger = logging.getLogger("app.fees.integrity")

Kind = Literal[
    "challan_total",  # expected: sum of the lines; found: the challan total
    "over_paid",  # expected: the challan total; found: allocated
    "negative_paid",  # expected: 0; found: allocated
    "void_paid",  # expected: 0; found: allocated to a void challan
    "discount_line",  # expected: the line its approved discount gives (0: none); found: the line
    "previous_balance",  # expected: at most this (0: wrong source); found: the printed balance
    "payment_allocations",  # expected: the payment; found: sum of its allocations
    "allocation_student",  # expected: 0; found: allocated to another student's challans
    "allocation_sign",  # expected: 0; found: allocated with the opposite sign
    "reversal_mirror",  # expected: minus the original; found: the reversal
    "reversal_allocations",  # expected: 0; found: what does not cancel the original
    "reversed_twice",  # expected: 1; found: the number of reversals (a count, not paisa)
    "receipt_count",  # expected: receipt numbers issued; found: payments (counts; no record)
    "challan_count",  # expected: challan numbers issued; found: challans (counts; no record)
    "orphan_allocation",  # expected: 0; found: allocated by or to a row that is gone
    "orphan_line",  # expected: 0; found: a line of a challan that is gone (no record)
]
RunStatus = Literal["ok", "mismatch", "failed"]

# Findings stored per run; mismatch_count keeps the true number. Bounds the write and the key
# locks it takes on challans.
MAX_STORED = 1000
_RETRY_SQLSTATES = {"40001", "40P01"}  # serialization failure, deadlock: try once more

# Numbers are taken in the transaction that writes the row (and handed back if it is skipped),
# so a counter above or below the row count means rows were removed or added around the app.
_COUNTERS = """
SELECT k.kind, NULL::uuid, NULL::uuid, k.expected, k.found
FROM (VALUES
  ('receipt_count',
    coalesce((SELECT last_value FROM number_sequences WHERE key = 'receipt'), 0)::bigint,
    (SELECT count(*) FROM payments)),
  ('challan_count',
    coalesce((SELECT last_value FROM number_sequences WHERE key = 'challan'), 0)::bigint,
    (SELECT count(*) FROM fee_challans))
) AS k(kind, expected, found)
WHERE k.expected <> k.found
"""

# Rows whose parent is gone (e.g. after a restore without its foreign keys).
_ORPHANS = """
SELECT 'orphan_allocation', ch.id, CASE WHEN ch.id IS NULL THEN p.id END, 0::bigint,
  a.amount_minor
FROM payment_allocations a
LEFT JOIN payments p ON p.id = a.payment_id
LEFT JOIN fee_challans ch ON ch.id = a.challan_id
WHERE p.id IS NULL OR ch.id IS NULL
UNION ALL
SELECT 'orphan_line', NULL, NULL, 0, i.amount_minor
FROM fee_challan_items i LEFT JOIN fee_challans ch ON ch.id = i.challan_id
WHERE ch.id IS NULL
"""

# Each query returns (kind, challan_id, payment_id, expected, found) for the current school.
_CHALLAN_SUMS = """
WITH items AS (
  SELECT challan_id, sum(amount_minor)::bigint AS total FROM fee_challan_items GROUP BY 1
), paid AS (
  SELECT challan_id, sum(amount_minor)::bigint AS total FROM payment_allocations GROUP BY 1
)
SELECT k.kind, ch.id, NULL::uuid, k.expected, k.found
FROM fee_challans ch
LEFT JOIN items i ON i.challan_id = ch.id
LEFT JOIN paid p ON p.challan_id = ch.id
CROSS JOIN LATERAL (VALUES
  ('challan_total', coalesce(i.total, 0), ch.total_minor, i.total IS DISTINCT FROM ch.total_minor),
  ('over_paid', ch.total_minor, coalesce(p.total, 0),
    ch.voided_at IS NULL AND p.total > ch.total_minor),
  ('negative_paid', 0, coalesce(p.total, 0), ch.voided_at IS NULL AND p.total < 0),
  ('void_paid', 0, coalesce(p.total, 0), ch.voided_at IS NOT NULL AND p.total <> 0)
) AS k(kind, expected, found, bad)
WHERE k.bad
"""

# A discount may have ended since; decided_at says it had been approved (born so, or decided).
_DISCOUNT_LINES = """
SELECT 'discount_line', i.challan_id, NULL::uuid, e.amount, i.amount_minor
FROM fee_challan_items i
JOIN fee_challans ch ON ch.id = i.challan_id
LEFT JOIN student_fee_adjustments a ON a.id = i.adjustment_id
LEFT JOIN fee_challan_items c ON c.challan_id = i.challan_id
  AND c.fee_head_id = i.fee_head_id AND c.adjustment_id IS NULL
CROSS JOIN LATERAL (SELECT CASE
  WHEN c.id IS NOT NULL AND a.status IN ('approved', 'ended') AND a.decided_at IS NOT NULL
    AND a.student_id = ch.student_id AND a.fee_head_id = i.fee_head_id
    AND ch.period BETWEEN a.first_period AND a.last_period
    -- approved before the challan was made; generation and approval can overlap
    AND a.decided_at <= ch.created_at + interval '5 minutes'
  THEN -(CASE a.type WHEN 'percent' THEN c.amount_minor * a.value / 100
    WHEN 'fixed' THEN least(a.value, c.amount_minor) ELSE c.amount_minor END)
  ELSE 0 END AS amount) e
WHERE i.adjustment_id IS NOT NULL AND i.amount_minor <> e.amount
"""

# The balance at issue cannot be recomputed later (payments move on), so only what must still
# hold: an earlier challan of the same student, and no more than its total.
_PREVIOUS = """
SELECT 'previous_balance', ch.id, NULL::uuid, coalesce(e.most, 0), v.balance_minor
FROM fee_challan_previous v
LEFT JOIN fee_challans ch ON ch.id = v.challan_id
LEFT JOIN fee_challans s ON s.id = v.source_challan_id
CROSS JOIN LATERAL (SELECT CASE
  WHEN s.student_id = ch.student_id AND s.period < ch.period THEN s.total_minor END AS most) e
WHERE e.most IS NULL OR v.balance_minor NOT BETWEEN 0 AND e.most
"""

_PAYMENT_SUMS = """
WITH alloc AS (
  SELECT a.payment_id, sum(a.amount_minor)::bigint AS total,
    coalesce(sum(abs(a.amount_minor)) FILTER (WHERE ch.student_id <> p.student_id), 0)::bigint
      AS other_student,
    coalesce(sum(abs(a.amount_minor))
      FILTER (WHERE sign(a.amount_minor) <> sign(p.amount_minor)), 0)::bigint AS wrong_sign
  FROM payment_allocations a
  JOIN payments p ON p.id = a.payment_id
  LEFT JOIN fee_challans ch ON ch.id = a.challan_id
  GROUP BY 1
)
SELECT k.kind, NULL::uuid, p.id, k.expected, k.found
FROM payments p
LEFT JOIN alloc x ON x.payment_id = p.id
CROSS JOIN LATERAL (VALUES
  ('payment_allocations', p.amount_minor, coalesce(x.total, 0),
    x.total IS DISTINCT FROM p.amount_minor),
  ('allocation_student', 0, x.other_student, x.other_student <> 0),
  ('allocation_sign', 0, x.wrong_sign, x.wrong_sign <> 0)
) AS k(kind, expected, found, bad)
WHERE k.bad
"""

_REVERSAL_MIRROR = """
SELECT 'reversal_mirror', NULL::uuid, p.id, coalesce(-o.amount_minor, 0), p.amount_minor
FROM payments p LEFT JOIN payments o ON o.id = p.reverses_payment_id
WHERE p.reverses_payment_id IS NOT NULL AND (o.id IS NULL
  OR o.reverses_payment_id IS NOT NULL OR o.student_id <> p.student_id
  OR o.method <> p.method OR p.amount_minor <> -o.amount_minor)
"""

# Per challan, the reversal's allocations and the original's must cancel out.
_REVERSAL_ALLOCATIONS = """
WITH side AS (
  SELECT p.id, a.challan_id, a.amount_minor
  FROM payments p JOIN payment_allocations a ON a.payment_id = p.id
  WHERE p.reverses_payment_id IS NOT NULL
  UNION ALL
  SELECT p.id, a.challan_id, a.amount_minor
  FROM payments p JOIN payment_allocations a ON a.payment_id = p.reverses_payment_id
), rest AS (
  SELECT id, sum(amount_minor) AS amount FROM side GROUP BY id, challan_id
  HAVING sum(amount_minor) <> 0
)
SELECT 'reversal_allocations', NULL::uuid, id, 0, sum(abs(amount))::bigint FROM rest GROUP BY id
"""

_REVERSED_TWICE = """
SELECT 'reversed_twice', NULL::uuid, o.id, 1, count(*)
FROM payments p LEFT JOIN payments o ON o.id = p.reverses_payment_id
WHERE p.reverses_payment_id IS NOT NULL
GROUP BY p.reverses_payment_id, o.id HAVING count(*) > 1
"""

_QUERIES = (  # the first two first: they survive the MAX_STORED cut
    _COUNTERS,
    _ORPHANS,
    _CHALLAN_SUMS,
    _DISCOUNT_LINES,
    _PREVIOUS,
    _PAYMENT_SUMS,
    _REVERSAL_MIRROR,
    _REVERSAL_ALLOCATIONS,
    _REVERSED_TWICE,
)

_INSERT_RUN = text(
    "INSERT INTO fee_integrity_runs (started_at, finished_at, status, challans_checked,"
    " payments_checked, mismatch_count)"
    " VALUES (now(), clock_timestamp(), :status, :challans, :payments, :mismatches) RETURNING id"
)
_INSERT_FINDINGS = text(
    "INSERT INTO fee_integrity_findings (run_id, kind, challan_id, payment_id, expected, found)"
    " SELECT :run, r.kind, r.challan, r.payment, r.expected, r.found FROM unnest("
    " CAST(:kinds AS text[]), CAST(:challans AS uuid[]), CAST(:payments AS uuid[]),"
    " CAST(:expected AS bigint[]), CAST(:found AS bigint[]))"
    " AS r(kind, challan, payment, expected, found)"
)


@dataclass(frozen=True)
class Outcome:
    tenant_id: UUID
    status: RunStatus | Literal["off", "busy"]  # off / busy: nothing was recorded
    mismatches: int = 0


async def _context(conn: AsyncConnection, tenant_id: UUID) -> None:
    await set_job_context(conn, tenant_id)
    await conn.execute(text("SET LOCAL statement_timeout = '120s'"))


async def _read(engine: AsyncEngine, tenant_id: UUID) -> tuple[list[Any], int, int]:
    """Findings and the numbers of challans and payments, all from one snapshot."""
    snapshot = engine.execution_options(isolation_level="REPEATABLE READ")
    async with snapshot.begin() as conn:
        await _context(conn, tenant_id)
        findings: list[Any] = []
        for query in _QUERIES:
            findings += (await conn.execute(text(query))).all()
        counts = (
            await conn.execute(
                text(
                    "SELECT (SELECT count(*) FROM fee_challans) AS challans,"
                    " (SELECT count(*) FROM payments) AS payments"
                )
            )
        ).one()
    return findings, counts.challans, counts.payments


async def _check(engine: AsyncEngine, tenant_id: UUID) -> Outcome:
    async with engine.begin() as conn:  # read committed: holds the lock and writes the result
        # one run per school at a time, across processes; released at commit
        locked = await conn.execute(
            text("SELECT pg_try_advisory_xact_lock(hashtextextended('fee_check:' || :t, 0))"),
            {"t": str(tenant_id)},
        )
        if not locked.scalar_one():
            return Outcome(tenant_id, "busy")
        await _context(conn, tenant_id)
        if (await conn.execute(text("SELECT current_user"))).scalar_one() != "fss_app":
            raise RuntimeError("the fee check must connect as fss_app")  # RLS scopes the queries
        enabled = await conn.execute(
            text("SELECT enabled FROM tenant_modules WHERE module_key = 'fees'")
        )
        if not enabled.scalar_one_or_none():
            return Outcome(tenant_id, "off")
        findings, challan_count, payment_count = await _read(engine, tenant_id)
        status: RunStatus = "mismatch" if findings else "ok"
        run_id = (
            await conn.execute(
                _INSERT_RUN,
                {
                    "status": status,
                    "challans": challan_count,
                    "payments": payment_count,
                    "mismatches": len(findings),
                },
            )
        ).scalar_one()
        if findings:
            # inserted in id order, the order collection locks challans in: no deadlock
            stored = sorted(findings[:MAX_STORED], key=lambda f: str(f[1] or f[2] or ""))
            kinds, challans, payments, expected, found = map(list, zip(*stored, strict=True))
            await conn.execute(
                _INSERT_FINDINGS,
                {
                    "run": run_id,
                    "kinds": kinds,
                    "challans": challans,
                    "payments": payments,
                    "expected": expected,
                    "found": found,
                },
            )
    if findings:  # logged once the run is committed; ids and counts only
        logger.error(
            json.dumps(
                {
                    "event": "fee_integrity_mismatch",
                    "tenant_id": str(tenant_id),
                    "run_id": str(run_id),
                    "mismatches": len(findings),
                    "kinds": Counter(f[0] for f in findings),
                }
            )
        )
    return Outcome(tenant_id, status, len(findings))


async def check_school(engine: AsyncEngine, tenant_id: UUID) -> Outcome:
    """Check one school. Never raises for a failed check: it is recorded as `failed`."""
    error = ""
    for attempt in (1, 2):
        try:
            return await _check(engine, tenant_id)
        except Exception as exc:
            error = type(exc).__name__  # never the message: it can carry row values
            sqlstate = getattr(exc.orig, "sqlstate", None) if isinstance(exc, DBAPIError) else None
            if attempt == 2 or sqlstate not in _RETRY_SQLSTATES:
                break
    recorded = True
    try:
        async with engine.begin() as conn:
            await _context(conn, tenant_id)
            await conn.execute(
                _INSERT_RUN, {"status": "failed", "challans": 0, "payments": 0, "mismatches": 0}
            )
    except Exception:  # database unreachable: the school shows as not checked (stale)
        recorded = False
    logger.error(
        json.dumps(
            {
                "event": "fee_integrity_failed",
                "tenant_id": str(tenant_id),
                "error": error,
                "recorded": recorded,
            }
        )
    )
    return Outcome(tenant_id, "failed")


async def check_all(engine: AsyncEngine) -> list[Outcome]:
    """Every school with the fees module on, one after another."""
    async with engine.begin() as conn:
        ids = list((await conn.execute(text("SELECT fee_check_school_ids()"))).scalars())
    # if the job is cut off by its time limit, it is not the same schools every night
    random.SystemRandom().shuffle(ids)
    return [await check_school(engine, tenant_id) for tenant_id in ids]


# ---- The school's own view of it ----

router = APIRouter()


class FeeCheckRun(BaseModel):
    id: UUID
    status: RunStatus
    started_at: datetime
    finished_at: datetime
    challans_checked: int
    payments_checked: int
    mismatch_count: int


class FeeCheckFinding(BaseModel):
    kind: Kind
    challan_id: UUID | None  # at most one of challan_id / payment_id; neither: school-wide
    challan_no: str | None
    payment_id: UUID | None
    receipt_no: str | None
    expected: int = Field(description="Paisa; a count for reversed_twice and *_count")
    found: int = Field(description="Paisa; a count for reversed_twice and *_count")


class FeeCheck(BaseModel):
    latest: FeeCheckRun | None  # null: never run
    last_completed: FeeCheckRun | None  # latest ok / mismatch run; the findings are its own
    stale: bool  # no completed check in the last 48 hours (never counts as OK)
    findings: list[FeeCheckFinding]
    total: int  # findings stored for that run (at most MAX_STORED)
    truncated: bool  # more were found than stored; mismatch_count has the true number
    page: int
    page_size: int


_RUNS = (
    "SELECT id, status, started_at, finished_at, challans_checked, payments_checked,"
    " mismatch_count FROM fee_integrity_runs"
)


@router.get("/integrity", operation_id="getFeeCheck", responses=ERRORS)
async def get_fee_check(
    db: CurrentTenantDB,
    # school_wide: findings can name any branch's challan or receipt
    _: Annotated[Access, guard(VIEW, school_wide=True)],
    page: Annotated[int, Query(ge=1, le=10000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> FeeCheck:
    """The latest nightly fee check of the school and what it found."""
    s = db.session
    latest = (await s.execute(text(_RUNS + " ORDER BY started_at DESC LIMIT 1"))).first()
    done = (
        await s.execute(text(_RUNS + " WHERE status <> 'failed' ORDER BY started_at DESC LIMIT 1"))
    ).first()
    stale: bool = (
        await s.execute(
            text(
                "SELECT coalesce(CAST(:at AS timestamptz) < now() - make_interval(hours => :h),"
                " true)"
            ),
            {"at": done.finished_at if done else None, "h": FEE_CHECK_STALE_HOURS},
        )
    ).scalar_one()
    rows: list[Any] = []
    total = 0
    if done and done.mismatch_count:
        total = (
            await s.execute(
                text("SELECT count(*) FROM fee_integrity_findings WHERE run_id = :run"),
                {"run": done.id},
            )
        ).scalar_one()
        rows = list(
            await s.execute(
                text(
                    "SELECT f.kind, f.challan_id, c.challan_no, f.payment_id, p.receipt_no,"
                    " f.expected, f.found FROM fee_integrity_findings f"
                    " LEFT JOIN fee_challans c ON c.id = f.challan_id"
                    " LEFT JOIN payments p ON p.id = f.payment_id"
                    " WHERE f.run_id = :run ORDER BY f.kind, c.challan_no, p.receipt_no, f.id"
                    " LIMIT :lim OFFSET :off"
                ),
                {"run": done.id, "lim": page_size, "off": (page - 1) * page_size},
            )
        )
    return FeeCheck(
        latest=FeeCheckRun(**latest._asdict()) if latest else None,
        last_completed=FeeCheckRun(**done._asdict()) if done else None,
        stale=stale,
        findings=[FeeCheckFinding(**r._asdict()) for r in rows],
        total=total,
        truncated=done is not None and total < done.mismatch_count,
        page=page,
        page_size=page_size,
    )
