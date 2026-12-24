"""Attendance keeps the section it was marked in (RULES R7.5).

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-24

Existing rows take the enrollment's current section: earlier moves were not recorded on the
row. The backfill runs as the table owner inside the migration's transaction, with RLS not
forced (no school is set, and every school is filled) and the audit triggers off (nobody
changed a mark, so updated_by/updated_at and the history stay as they were). ALTER TABLE
locks the tables until commit, so no one else sees that state.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# the backfill reads and writes the first two; the foreign key check reads `sections`
_RLS_TABLES = ("student_attendance", "enrollments", "sections")


def upgrade() -> None:
    op.add_column("student_attendance", sa.Column("section_id", sa.Uuid, nullable=True))
    for table in _RLS_TABLES:
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE student_attendance DISABLE TRIGGER audit_stamp")
    op.execute("ALTER TABLE student_attendance DISABLE TRIGGER audit_log")
    op.execute(
        "UPDATE student_attendance a SET section_id = e.section_id FROM enrollments e"
        " WHERE e.tenant_id = a.tenant_id AND e.id = a.enrollment_id"
    )
    op.execute("ALTER TABLE student_attendance ENABLE TRIGGER audit_stamp")
    op.execute("ALTER TABLE student_attendance ENABLE TRIGGER audit_log")
    op.alter_column("student_attendance", "section_id", nullable=False)
    op.create_foreign_key(
        "student_attendance_section_fkey",
        "student_attendance",
        "sections",
        ["tenant_id", "section_id"],
        ["tenant_id", "id"],
    )
    op.create_index(
        "student_attendance_section", "student_attendance", ["tenant_id", "section_id", "date"]
    )
    for table in _RLS_TABLES:
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_column("student_attendance", "section_id")  # takes its index and foreign key
