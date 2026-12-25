"""Student CSV import: one row per uploaded file (M2).

Revision ID: 0017
Revises: 0016
Create Date: 2026-12-25

The uploaded rows are personal data and live here only while the import is open: they are set to
NULL when it is imported, discarded or (after 7 days) expired, and a CHECK keeps it that way.
The table is stamped but not copied to audit_log, which is append-only and would keep the rows
for ever (the students, guardians and families created from them are audited as usual).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(["tenant_id", column], [f"{target}.tenant_id", f"{target}.id"])


def upgrade() -> None:
    op.create_table(
        "student_imports",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("session_id", sa.Uuid, nullable=False),
        sa.Column("status", sa.Text, server_default="checked", nullable=False),
        sa.Column("file_sha256", sa.Text, nullable=False),
        sa.Column("row_count", sa.Integer, nullable=False),
        sa.Column("rows", JSONB(none_as_null=True), nullable=True),
        sa.Column("decisions", JSONB(none_as_null=True), nullable=True),
        sa.Column("summary", JSONB(none_as_null=True), nullable=True),  # counts only
        sa.Column("imported_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("branch_id", "branches"),
        _fk("session_id", "academic_sessions"),
        sa.CheckConstraint(
            "status IN ('checked', 'imported', 'discarded', 'expired')",
            name="student_imports_status",
        ),
        sa.CheckConstraint(
            "(status = 'checked') = (rows IS NOT NULL)"
            " AND (status = 'checked' OR decisions IS NULL)",
            name="student_imports_rows_cleared",
        ),
    )
    # the same file can never be imported twice in one school
    op.create_index(
        "student_imports_file_key",
        "student_imports",
        ["tenant_id", "file_sha256"],
        unique=True,
        postgresql_where=sa.text("status = 'imported'"),
    )
    op.create_index(
        "student_imports_open", "student_imports", ["tenant_id", "status", "created_at"]
    )
    tenant_table("student_imports", "SELECT", "INSERT", "UPDATE", log=False)


def downgrade() -> None:
    op.drop_table("student_imports")
