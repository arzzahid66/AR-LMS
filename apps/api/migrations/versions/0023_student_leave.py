"""Leave requests for students (M3): a parent asks, the school decides.

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-26

Feature flag `leave_requests`, off for every school. The database itself stops two waiting or
approved requests of one child from overlapping (exclusion constraint). Rows are never deleted,
and the app may change only the status, the school's note and the version.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def upgrade() -> None:
    # btree_gist lets the exclusion constraint compare uuids. A trusted extension, so the
    # database owner may add it; its functions stay out of `public` (nothing there is for PUBLIC).
    op.execute("CREATE SCHEMA IF NOT EXISTS extensions")
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions")

    op.create_table(
        "student_leave_requests",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("from_date", sa.Date, nullable=False),
        sa.Column("to_date", sa.Date, nullable=False),
        sa.Column("reason", sa.Text, nullable=False),
        sa.Column("status", sa.Text, server_default="pending", nullable=False),
        sa.Column("note", sa.Text, nullable=True),  # the school's, for a rejection
        # goes up with every change: a decision names the version it saw
        sa.Column("version", sa.Integer, server_default=sa.text("1"), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.ForeignKeyConstraint(["tenant_id", "student_id"], ["students.tenant_id", "students.id"]),
        sa.CheckConstraint(
            "to_date >= from_date AND to_date - from_date < 30", name="student_leave_days"
        ),
        sa.CheckConstraint("char_length(reason) BETWEEN 3 AND 500", name="student_leave_reason"),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'withdrawn')",
            name="student_leave_status",
        ),
        sa.CheckConstraint(
            "(status = 'rejected') = (note IS NOT NULL) AND char_length(note) BETWEEN 1 AND 500",
            name="student_leave_note",
        ),
    )
    op.execute(
        "ALTER TABLE student_leave_requests ADD CONSTRAINT student_leave_no_overlap"
        " EXCLUDE USING gist (tenant_id WITH =, student_id WITH =,"
        " daterange(from_date, to_date, '[]') WITH &&)"
        " WHERE (status IN ('pending', 'approved'))"
    )
    # the sheet: a child's live requests that have not ended before the day
    op.create_index(
        "student_leave_live",
        "student_leave_requests",
        ["tenant_id", "student_id", "to_date"],
        postgresql_where=sa.text("status IN ('pending', 'approved')"),
    )
    op.create_index(
        "student_leave_child", "student_leave_requests", ["tenant_id", "student_id", "created_at"]
    )
    # a parent login's requests of today
    op.create_index(
        "student_leave_asker", "student_leave_requests", ["tenant_id", "created_by", "created_at"]
    )
    tenant_table("student_leave_requests", "SELECT", "INSERT", "UPDATE (status, note, version)")

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('leave_requests', 'off',"
        " 'Student leave requests from parents') ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row and the extension stay; unused code ignores them.
    op.drop_table("student_leave_requests")
