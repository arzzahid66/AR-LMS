"""Academics core: classes, sections, subjects, families, guardians, students, enrollments, staff.

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-23

docs/DB-ARCHITECTURE.md §6.2-6.3. Every table: tenant_id, composite keys, forced RLS, audit
trigger. Also `number_sequences` (per-school counters for admission/employee/family numbers)
and the new catalog permissions (academics.*, staff.*) for the existing schools' system roles.
Omitted until used: teaching_assignments, duplicate_candidates, photo_key, shift/salary columns.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MIGRATION_ACTOR = "00000000-0000-0000-0000-00000000005e"

# Snapshot (migrations never import app code): new keys per system role.
_NEW_PERMISSIONS: dict[str, list[str]] = {
    "admin": ["academics.view", "academics.manage", "staff.view", "staff.manage"],
    "principal": ["academics.view", "academics.manage", "staff.view", "staff.manage"],
    "accountant": ["academics.view"],
    "teacher": ["academics.view"],
}

_TABLES = (
    "number_sequences",
    "classes",
    "subjects",
    "staff",
    "sections",
    "class_subjects",
    "families",
    "guardians",
    "students",
    "student_guardians",
    "enrollments",
)


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def _fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(["tenant_id", column], [f"{target}.tenant_id", f"{target}.id"])


def upgrade() -> None:
    op.create_table(
        "number_sequences",
        tenant_id_column(),
        _id(),
        sa.Column("key", sa.Text, nullable=False),
        sa.Column("last_value", sa.BigInteger, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.UniqueConstraint("tenant_id", "key", name="number_sequences_key"),
    )
    tenant_table("number_sequences", "SELECT", "INSERT", "UPDATE", log=False)

    op.create_table(
        "classes",
        tenant_id_column(),
        _id(),
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("level_order", sa.Integer, server_default="0", nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("classes", "branch_id", "branches"),
        sa.UniqueConstraint("tenant_id", "branch_id", "name", name="classes_name_key"),
        sa.CheckConstraint("length(name) BETWEEN 1 AND 100", name="classes_name_length"),
    )
    tenant_table("classes", "SELECT", "INSERT", "UPDATE", "DELETE")

    op.create_table(
        "subjects",
        tenant_id_column(),
        _id(),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("code", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.UniqueConstraint("tenant_id", "name", name="subjects_name_key"),
        sa.CheckConstraint("length(name) BETWEEN 1 AND 100", name="subjects_name_length"),
    )
    op.create_index(
        "subjects_code_key",
        "subjects",
        ["tenant_id", "code"],
        unique=True,
        postgresql_where=sa.text("code IS NOT NULL"),
    )
    tenant_table("subjects", "SELECT", "INSERT", "UPDATE", "DELETE")

    op.create_table(
        "staff",
        tenant_id_column(),
        _id(),
        sa.Column("user_id", sa.Uuid, nullable=True),
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("employee_no", sa.Text, nullable=False),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("designation", sa.Text, nullable=True),
        sa.Column("cnic", sa.Text, nullable=True),
        sa.Column("phone", sa.Text, nullable=True),
        sa.Column("joined_on", sa.Date, nullable=True),
        sa.Column("status", sa.Text, server_default="active", nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("staff", "branch_id", "branches"),
        _fk("staff", "user_id", "users"),
        sa.UniqueConstraint("tenant_id", "employee_no", name="staff_employee_no_key"),
        sa.CheckConstraint("status IN ('active', 'inactive')", name="staff_status"),
        sa.CheckConstraint("length(name) BETWEEN 1 AND 200", name="staff_name_length"),
    )
    op.create_index(
        "staff_user_key",
        "staff",
        ["tenant_id", "user_id"],
        unique=True,
        postgresql_where=sa.text("user_id IS NOT NULL"),
    )
    op.create_index("staff_branch", "staff", ["tenant_id", "branch_id", "status"])
    tenant_table("staff", "SELECT", "INSERT", "UPDATE")

    op.create_table(
        "sections",
        tenant_id_column(),
        _id(),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("class_teacher_id", sa.Uuid, nullable=True),
        sa.Column("capacity", sa.Integer, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("sections", "class_id", "classes"),
        _fk("sections", "class_teacher_id", "staff"),
        sa.UniqueConstraint("tenant_id", "class_id", "name", name="sections_name_key"),
        sa.CheckConstraint("length(name) BETWEEN 1 AND 50", name="sections_name_length"),
        sa.CheckConstraint("capacity IS NULL OR capacity > 0", name="sections_capacity"),
    )
    tenant_table("sections", "SELECT", "INSERT", "UPDATE", "DELETE")

    op.create_table(
        "class_subjects",
        tenant_id_column(),
        _id(),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("class_subjects", "class_id", "classes"),
        _fk("class_subjects", "subject_id", "subjects"),
        sa.UniqueConstraint("tenant_id", "class_id", "subject_id", name="class_subjects_key"),
    )
    tenant_table("class_subjects", "SELECT", "INSERT", "DELETE")

    op.create_table(
        "families",
        tenant_id_column(),
        _id(),
        sa.Column("family_no", sa.Text, nullable=False),
        sa.Column("primary_phone", sa.Text, nullable=True),
        sa.Column("address", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.UniqueConstraint("tenant_id", "family_no", name="families_family_no_key"),
    )
    tenant_table("families", "SELECT", "INSERT", "UPDATE")

    op.create_table(
        "guardians",
        tenant_id_column(),
        _id(),
        sa.Column("family_id", sa.Uuid, nullable=False),
        sa.Column("user_id", sa.Uuid, nullable=True),
        sa.Column("first_name", sa.Text, nullable=False),
        sa.Column("last_name", sa.Text, nullable=True),
        sa.Column("phone", sa.Text, nullable=True),
        sa.Column("cnic", sa.Text, nullable=True),
        sa.Column("email", sa.Text, nullable=True),
        sa.Column("relation", sa.Text, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("guardians", "family_id", "families"),
        _fk("guardians", "user_id", "users"),
        sa.CheckConstraint("length(first_name) BETWEEN 1 AND 100", name="guardians_name_length"),
    )
    op.create_index("guardians_family", "guardians", ["tenant_id", "family_id"])
    tenant_table("guardians", "SELECT", "INSERT", "UPDATE")

    op.create_table(
        "students",
        tenant_id_column(),
        _id(),
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("admission_no", sa.Text, nullable=False),
        sa.Column("family_id", sa.Uuid, nullable=False),
        sa.Column("user_id", sa.Uuid, nullable=True),
        sa.Column("first_name", sa.Text, nullable=False),
        sa.Column("last_name", sa.Text, nullable=True),
        sa.Column("dob", sa.Date, nullable=True),
        sa.Column("gender", sa.Text, nullable=True),
        sa.Column("form_b_no", sa.Text, nullable=True),
        sa.Column("blood_group", sa.Text, nullable=True),
        sa.Column("religion", sa.Text, nullable=True),
        sa.Column("nationality", sa.Text, nullable=True),
        sa.Column("status", sa.Text, server_default="active", nullable=False),
        sa.Column("admitted_on", sa.Date, nullable=True),
        sa.Column("medical_notes", sa.Text, nullable=True),
        sa.Column("emergency_name", sa.Text, nullable=True),
        sa.Column("emergency_phone", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("students", "branch_id", "branches"),
        _fk("students", "family_id", "families"),
        _fk("students", "user_id", "users"),
        sa.UniqueConstraint("tenant_id", "admission_no", name="students_admission_no_key"),
        sa.CheckConstraint("status IN ('active', 'inactive', 'alumni')", name="students_status"),
        sa.CheckConstraint(
            "gender IS NULL OR gender IN ('male', 'female', 'other')", name="students_gender"
        ),
        sa.CheckConstraint("length(first_name) BETWEEN 1 AND 100", name="students_name_length"),
    )
    op.create_index("students_status", "students", ["tenant_id", "branch_id", "status"])
    op.create_index("students_family", "students", ["tenant_id", "family_id"])
    tenant_table("students", "SELECT", "INSERT", "UPDATE")

    op.create_table(
        "student_guardians",
        tenant_id_column(),
        _id(),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("guardian_id", sa.Uuid, nullable=False),
        sa.Column("is_primary", sa.Boolean, server_default=sa.false(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("student_guardians", "student_id", "students"),
        _fk("student_guardians", "guardian_id", "guardians"),
        sa.UniqueConstraint("tenant_id", "student_id", "guardian_id", name="student_guardians_key"),
    )
    tenant_table("student_guardians", "SELECT", "INSERT", "UPDATE")

    op.create_table(
        "enrollments",
        tenant_id_column(),
        _id(),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("session_id", sa.Uuid, nullable=False),
        sa.Column("section_id", sa.Uuid, nullable=False),
        sa.Column("roll_no", sa.Integer, nullable=True),
        sa.Column("status", sa.Text, server_default="enrolled", nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("enrollments", "student_id", "students"),
        _fk("enrollments", "session_id", "academic_sessions"),
        _fk("enrollments", "section_id", "sections"),
        # one row per student per session (promotion = a new row in the next session)
        sa.UniqueConstraint(
            "tenant_id", "student_id", "session_id", name="enrollments_student_key"
        ),
        sa.CheckConstraint("status IN ('enrolled', 'promoted', 'left')", name="enrollments_status"),
        sa.CheckConstraint("roll_no IS NULL OR roll_no > 0", name="enrollments_roll_no"),
    )
    op.create_index(
        "enrollments_roll_key",
        "enrollments",
        ["tenant_id", "session_id", "section_id", "roll_no"],
        unique=True,
        postgresql_where=sa.text("roll_no IS NOT NULL"),
    )
    op.create_index("enrollments_section", "enrollments", ["tenant_id", "session_id", "section_id"])
    tenant_table("enrollments", "SELECT", "INSERT", "UPDATE")

    # New catalog permissions for schools that already exist (new schools get them from
    # app.core.rbac.seed_system_roles). The owner is bound by FORCE RLS: set each context.
    bind = op.get_bind()
    for (tid,) in list(bind.execute(sa.text("SELECT id FROM tenants"))):
        bind.execute(
            sa.text(
                "SELECT set_config('app.tenant_id', :t, true), set_config('app.user_id', :u, true)"
            ),
            {"t": str(tid), "u": MIGRATION_ACTOR},
        )
        for role_key, permissions in _NEW_PERMISSIONS.items():
            for permission in permissions:
                bind.execute(
                    sa.text(
                        "INSERT INTO role_permissions (role_id, permission_key)"
                        " SELECT id, :p FROM roles WHERE key = :k AND is_system"
                        " ON CONFLICT DO NOTHING"
                    ),
                    {"k": role_key, "p": permission},
                )


def downgrade() -> None:
    for table in reversed(_TABLES):
        op.drop_table(table)
    # role_permissions rows for academics.*/staff.* stay: unknown keys grant nothing.
