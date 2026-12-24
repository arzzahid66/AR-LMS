"""Nightly fee integrity check: its results (M4).

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-24

docs/DB-ARCHITECTURE.md §6.7, RULES R4.6. One row per school and run, one row per mismatch.
fss_app may only SELECT and INSERT them; fss_platform sees the runs' counts, never the findings.

`fee_check_school_ids()` lets the worker (fss_app) walk the schools: ids only; everything else
it reads is inside that school's own tenant context.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PLATFORM_COLUMNS = (
    "tenant_id, started_at, finished_at, status, challans_checked, payments_checked, mismatch_count"
)


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(["tenant_id", column], [f"{target}.tenant_id", f"{target}.id"])


def upgrade() -> None:
    op.create_table(
        "fee_integrity_runs",
        tenant_id_column(),
        _id(),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("challans_checked", sa.Integer, nullable=False),
        sa.Column("payments_checked", sa.Integer, nullable=False),
        sa.Column("mismatch_count", sa.Integer, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint("status IN ('ok', 'mismatch', 'failed')", name="fee_runs_status"),
        sa.CheckConstraint("(status = 'mismatch') = (mismatch_count > 0)", name="fee_runs_count"),
    )
    op.create_index("fee_integrity_runs_latest", "fee_integrity_runs", ["tenant_id", "started_at"])
    tenant_table("fee_integrity_runs", "SELECT", "INSERT")
    op.execute(f"GRANT SELECT ({_PLATFORM_COLUMNS}) ON fee_integrity_runs TO fss_platform")

    op.create_table(
        "fee_integrity_findings",
        tenant_id_column(),
        _id(),
        sa.Column("run_id", sa.Uuid, nullable=False),
        sa.Column("kind", sa.Text, nullable=False),
        sa.Column("challan_id", sa.Uuid, nullable=True),  # exactly one of the two records
        sa.Column("payment_id", sa.Uuid, nullable=True),
        sa.Column("expected", sa.BigInteger, nullable=False),  # paisa (reversed_twice: a count)
        sa.Column("found", sa.BigInteger, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("run_id", "fee_integrity_runs"),
        _fk("challan_id", "fee_challans"),
        _fk("payment_id", "payments"),
        sa.CheckConstraint("num_nonnulls(challan_id, payment_id) = 1", name="fee_findings_record"),
    )
    op.create_index("fee_integrity_findings_run", "fee_integrity_findings", ["tenant_id", "run_id"])
    # Stamped but not copied to audit_log: the rows are already an append-only record, and the
    # copy made a mass mismatch three times slower (longer key locks on the challans).
    tenant_table("fee_integrity_findings", "SELECT", "INSERT", log=False)

    op.execute(
        "CREATE FUNCTION fee_check_school_ids() RETURNS SETOF uuid"
        " LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$"
        " SELECT id FROM public.tenants ORDER BY id $$"
    )
    op.execute("REVOKE ALL ON FUNCTION fee_check_school_ids() FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION fee_check_school_ids() TO fss_app")


def downgrade() -> None:
    op.execute("DROP FUNCTION fee_check_school_ids()")
    op.drop_table("fee_integrity_findings")
    op.drop_table("fee_integrity_runs")
