"""Staff attendance marked by the office, and staff shift times (M3).

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-25

docs/DB-ARCHITECTURE.md §6.4. One row per staff member per day. It keeps the branch it was
marked in and the shift its late minutes were computed with. `version` lets a save detect that
someone else changed the row. No DELETE grant: a wrong mark is corrected, and the audit
trigger keeps the old value.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(["tenant_id", column], [f"{target}.tenant_id", f"{target}.id"])


def upgrade() -> None:
    op.add_column("staff", sa.Column("shift_start", sa.Time, nullable=True))
    op.add_column("staff", sa.Column("shift_end", sa.Time, nullable=True))
    op.create_check_constraint("staff_shift_order", "staff", "shift_end > shift_start")

    op.create_table(
        "staff_attendance",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("staff_id", sa.Uuid, nullable=False),
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("date", sa.Date, nullable=False),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("check_in", sa.Time, nullable=True),  # school wall-clock time
        sa.Column("check_out", sa.Time, nullable=True),
        sa.Column("shift_start", sa.Time, nullable=True),
        sa.Column("shift_end", sa.Time, nullable=True),
        sa.Column("late_minutes", sa.Integer, nullable=True),
        sa.Column("note", sa.Text, nullable=True),
        sa.Column("source", sa.Text, server_default="manual", nullable=False),
        sa.Column("version", sa.Integer, server_default="1", nullable=False),
        sa.Column("marked_by", sa.Uuid, nullable=False),
        sa.Column("marked_at", sa.DateTime(timezone=True), nullable=False),
        # marked by the member's own login, decided when marked: unlinking it later changes nothing
        sa.Column("self_marked", sa.Boolean, server_default=sa.false(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("staff_id", "staff"),
        _fk("branch_id", "branches"),
        _fk("marked_by", "users"),
        sa.UniqueConstraint("tenant_id", "staff_id", "date", name="staff_attendance_day_key"),
        sa.CheckConstraint("status IN ('P', 'A', 'L', 'LV', 'HD')", name="staff_attendance_status"),
        sa.CheckConstraint("source = 'manual'", name="staff_attendance_source"),
        sa.CheckConstraint("check_out >= check_in", name="staff_attendance_times"),
        sa.CheckConstraint(
            "status NOT IN ('A', 'LV') OR num_nonnulls(check_in, check_out) = 0",
            name="staff_attendance_away",
        ),
        sa.CheckConstraint("late_minutes >= 0", name="staff_attendance_late"),
        sa.CheckConstraint("length(note) <= 500", name="staff_attendance_note"),
    )
    op.create_index(
        "staff_attendance_branch_day", "staff_attendance", ["tenant_id", "branch_id", "date"]
    )
    # who, which day, which branch and which shift are never rewritten
    tenant_table(
        "staff_attendance",
        "SELECT",
        "INSERT",
        "UPDATE (status, check_in, check_out, late_minutes, note, version, marked_by,"
        " marked_at, self_marked)",
    )


def downgrade() -> None:
    op.drop_table("staff_attendance")
    op.drop_constraint("staff_shift_order", "staff")
    op.drop_column("staff", "shift_end")
    op.drop_column("staff", "shift_start")
