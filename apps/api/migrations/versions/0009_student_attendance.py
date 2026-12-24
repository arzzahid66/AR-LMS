"""Student attendance (M3): one row per enrollment per day.

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-23

docs/DB-ARCHITECTURE.md §6.4. Omitted until used: check-in/out, period, device,
attendance_settings. No DELETE grant: a wrong mark is corrected, and the audit trigger keeps
the old value.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "student_attendance",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("enrollment_id", sa.Uuid, nullable=False),
        sa.Column("date", sa.Date, nullable=False),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("source", sa.Text, server_default="manual", nullable=False),
        sa.Column("marked_by", sa.Uuid, nullable=False),
        sa.Column("marked_at", sa.DateTime(timezone=True), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "enrollment_id"], ["enrollments.tenant_id", "enrollments.id"]
        ),
        sa.ForeignKeyConstraint(["tenant_id", "marked_by"], ["users.tenant_id", "users.id"]),
        sa.UniqueConstraint(
            "tenant_id", "enrollment_id", "date", name="student_attendance_day_key"
        ),
        sa.CheckConstraint(
            "status IN ('P', 'A', 'L', 'LV', 'HD')", name="student_attendance_status"
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'qr', 'face', 'biometric')", name="student_attendance_source"
        ),
    )
    op.create_index(
        "student_attendance_date", "student_attendance", ["tenant_id", "date", "enrollment_id"]
    )
    tenant_table("student_attendance", "SELECT", "INSERT", "UPDATE")


def downgrade() -> None:
    op.drop_table("student_attendance")
