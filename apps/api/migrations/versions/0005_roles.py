"""Roles, permissions, branch-scoped user roles, academic sessions; users audit with redaction.

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-23
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MIGRATION_ACTOR = "00000000-0000-0000-0000-00000000005e"  # stamped on backfilled rows

# Snapshot of the default roles at this revision (migrations never import app code).
_AREAS = (
    "users",
    "roles",
    "branches",
    "sessions",
    "settings",
    "students",
    "attendance",
    "fees",
    "announcements",
)
_ALL = [f"{a}.{v}" for a in _AREAS for v in ("view", "manage")]
_DEFAULT_ROLES: dict[str, tuple[str, list[str]]] = {
    "admin": ("Administrator", _ALL),
    "principal": ("Principal", _ALL),
    "accountant": ("Accountant", ["fees.view", "fees.manage", "students.view"]),
    "teacher": ("Teacher", ["attendance.view", "attendance.manage", "students.view"]),
    "parent": ("Parent", []),
    "student": ("Student", []),
}


def upgrade() -> None:
    op.add_column(
        "branches", sa.Column("is_active", sa.Boolean, server_default=sa.true(), nullable=False)
    )

    op.create_table(
        "roles",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("key", sa.Text, nullable=False),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("is_system", sa.Boolean, server_default=sa.false(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.UniqueConstraint("tenant_id", "key", name="roles_key_key"),
        sa.CheckConstraint("key ~ '^[a-z][a-z0-9_]{1,39}$'", name="roles_key_format"),
        sa.CheckConstraint("length(name) BETWEEN 1 AND 100", name="roles_name_length"),
    )
    tenant_table("roles", "SELECT", "INSERT", "UPDATE", "DELETE")

    op.create_table(
        "role_permissions",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("role_id", sa.Uuid, nullable=False),
        sa.Column("permission_key", sa.Text, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id", "role_id"], ["roles.tenant_id", "roles.id"]),
        sa.UniqueConstraint("tenant_id", "role_id", "permission_key", name="role_permissions_key"),
        sa.CheckConstraint(
            "permission_key ~ '^[a-z]+\\.(view|manage)$'", name="role_permissions_format"
        ),
    )
    tenant_table("role_permissions", "SELECT", "INSERT", "DELETE")

    op.create_table(
        "user_roles",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("user_id", sa.Uuid, nullable=False),
        sa.Column("role_id", sa.Uuid, nullable=False),
        sa.Column("branch_id", sa.Uuid, nullable=True),  # NULL = all branches
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id", "user_id"], ["users.tenant_id", "users.id"]),
        sa.ForeignKeyConstraint(["tenant_id", "role_id"], ["roles.tenant_id", "roles.id"]),
        # NULL branch_id skips this check (MATCH SIMPLE); tenant_id is part of the key, so a
        # branch of another school can never be referenced.
        sa.ForeignKeyConstraint(["tenant_id", "branch_id"], ["branches.tenant_id", "branches.id"]),
    )
    op.execute(
        "CREATE UNIQUE INDEX user_roles_unique ON user_roles"
        " (tenant_id, user_id, role_id,"
        " coalesce(branch_id, '00000000-0000-0000-0000-000000000000'))"
    )
    op.create_index("user_roles_user", "user_roles", ["tenant_id", "user_id"])
    tenant_table("user_roles", "SELECT", "INSERT", "DELETE")

    op.create_table(
        "academic_sessions",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("starts_on", sa.Date, nullable=False),
        sa.Column("ends_on", sa.Date, nullable=False),
        sa.Column("is_current", sa.Boolean, server_default=sa.false(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.UniqueConstraint("tenant_id", "name", name="academic_sessions_name_key"),
        sa.CheckConstraint("ends_on > starts_on", name="academic_sessions_dates"),
        sa.CheckConstraint("length(name) BETWEEN 1 AND 100", name="academic_sessions_name_length"),
    )
    op.create_index(
        "academic_sessions_one_current",
        "academic_sessions",
        ["tenant_id"],
        unique=True,
        postgresql_where="is_current",
    )
    tenant_table("academic_sessions", "SELECT", "INSERT", "UPDATE")

    # audit_log_row() can now redact columns: TG_ARGV[1] = comma-separated names to drop from
    # the before/after JSON. Same owner, same SECURITY DEFINER, same search_path as before.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION audit_log_row() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
        DECLARE
          redact text[] := CASE WHEN TG_NARGS > 1 THEN string_to_array(TG_ARGV[1], ',')
                                ELSE ARRAY[]::text[] END;
          old_row jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) - redact END;
          new_row jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) - redact END;
          r jsonb := coalesce(new_row, old_row);
        BEGIN
          INSERT INTO public.audit_log
            (tenant_id, actor_user_id, action, table_name, row_id, before, after, ip, reason)
          VALUES (
            (r ->> TG_ARGV[0])::uuid,
            nullif(current_setting('app.user_id', true), '')::uuid,
            TG_OP, TG_TABLE_NAME, r ->> 'id', old_row, new_row,
            nullif(current_setting('app.client_ip', true), '')::inet,
            nullif(current_setting('app.reason', true), '')
          );
          RETURN NULL;
        END
        $$
        """
    )
    # users: audited now, with the password hash never copied into the append-only log.
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON users"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', 'password_hash')"
    )

    # Backfill the system roles for schools that already exist (new schools get them from
    # app.core.rbac.seed_system_roles). The owner is bound by FORCE RLS: set each context.
    bind = op.get_bind()
    tenant_ids = [r[0] for r in bind.execute(sa.text("SELECT id FROM tenants"))]
    for tid in tenant_ids:
        bind.execute(
            sa.text(
                "SELECT set_config('app.tenant_id', :t, true), set_config('app.user_id', :u, true)"
            ),
            {"t": str(tid), "u": MIGRATION_ACTOR},
        )
        for key, (name, permissions) in _DEFAULT_ROLES.items():
            role_id = bind.execute(
                sa.text(
                    "INSERT INTO roles (key, name, is_system) VALUES (:k, :n, true)"
                    " ON CONFLICT DO NOTHING RETURNING id"
                ),
                {"k": key, "n": name},
            ).scalar_one_or_none()
            for permission in permissions if role_id else []:
                bind.execute(
                    sa.text(
                        "INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"
                    ),
                    {"r": role_id, "p": permission},
                )


def downgrade() -> None:
    op.execute("DROP TRIGGER audit_log ON users")
    op.drop_table("academic_sessions")
    op.drop_table("user_roles")
    op.drop_table("role_permissions")
    op.drop_table("roles")
    op.drop_column("branches", "is_active")
    # audit_log_row() keeps the redaction-capable body: it is backward compatible.
