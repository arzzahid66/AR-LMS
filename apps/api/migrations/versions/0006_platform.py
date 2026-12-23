"""Super Admin platform: super_admins, plans, subscriptions, platform_audit_log, grants.

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-23

The role `fss_platform` is created by infra/postgres/init/01-roles.sh (needs a superuser for
BYPASSRLS); this migration only grants it the minimum on each table. It has no grant on the
school-facing token tables, on audit_log (written by trigger only) or on anything it doesn't
need, and may only INSERT/SELECT platform_audit_log.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from migrations.helpers import add_audit_triggers, audit_columns, enable_rls, tenant_id_column

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PLATFORM_ROLE = "fss_platform"

# table -> privileges for fss_platform (explicit; nothing by default)
GRANTS: dict[str, tuple[str, ...]] = {
    "tenants": ("SELECT", "INSERT", "UPDATE"),
    "tenant_domains": ("SELECT", "INSERT"),
    "tenant_branding": ("SELECT", "INSERT", "UPDATE"),
    "tenant_modules": ("SELECT", "INSERT", "UPDATE"),
    "branches": ("SELECT", "INSERT"),
    "academic_sessions": ("SELECT", "INSERT"),
    "roles": ("SELECT", "INSERT"),
    "role_permissions": ("SELECT", "INSERT"),
    "user_roles": ("SELECT", "INSERT"),
    "users": ("SELECT", "INSERT"),  # onboarding creates the first admin; no password resets here
    "feature_flags": ("SELECT", "INSERT", "UPDATE"),
    "feature_flag_tenants": ("SELECT", "INSERT", "DELETE"),
    "plans": ("SELECT", "INSERT", "UPDATE", "DELETE"),
    "subscriptions": ("SELECT", "INSERT", "UPDATE"),
    "super_admins": ("SELECT", "UPDATE"),  # no INSERT: super admins come from the CLI only
    "platform_audit_log": ("SELECT", "INSERT"),  # append-only
}


def upgrade() -> None:
    op.execute(
        f"""
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{PLATFORM_ROLE}') THEN
            RAISE EXCEPTION 'role {PLATFORM_ROLE} is missing: create it as a superuser first'
              USING HINT = 'see infra/postgres/init/01-roles.sh';
          END IF;
          EXECUTE format('GRANT CONNECT ON DATABASE %I TO {PLATFORM_ROLE}', current_database());
        END $$
        """  # noqa: S608 (constant role name)
    )
    op.execute(f"GRANT USAGE ON SCHEMA public TO {PLATFORM_ROLE}")
    op.execute(f"GRANT EXECUTE ON FUNCTION uuidv7() TO {PLATFORM_ROLE}")

    op.create_table(
        "super_admins",
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("email", sa.Text, nullable=False),
        sa.Column("password_hash", sa.Text, nullable=False),
        sa.Column("totp_secret", sa.Text, nullable=False),  # base32; 2FA is mandatory
        sa.Column("totp_confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_totp_step", sa.BigInteger, nullable=True),  # replay protection
        sa.Column("status", sa.Text, server_default="active", nullable=False),
        sa.Column("failed_login_count", sa.Integer, server_default="0", nullable=False),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("token_version", sa.Integer, server_default="0", nullable=False),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint("status IN ('active', 'disabled')", name="super_admins_status"),
        sa.CheckConstraint("password_hash LIKE '$argon2id$%'", name="super_admins_argon2id"),
        sa.CheckConstraint("email = lower(email)", name="super_admins_email_lower"),
        sa.UniqueConstraint("email", name="super_admins_email_key"),
    )

    # Plans: global catalogue. modules = {module_key: {limits}}; limits = plan-wide limits.
    op.create_table(
        "plans",
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("key", sa.Text, nullable=False),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column(
            "modules", postgresql.JSONB, server_default=sa.text("'{}'::jsonb"), nullable=False
        ),
        sa.Column(
            "limits", postgresql.JSONB, server_default=sa.text("'{}'::jsonb"), nullable=False
        ),
        sa.Column("is_active", sa.Boolean, server_default=sa.true(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("key", name="plans_key_key"),
        sa.CheckConstraint("key ~ '^[a-z][a-z0-9_-]{1,39}$'", name="plans_key_format"),
        sa.CheckConstraint("jsonb_typeof(modules) = 'object'", name="plans_modules_object"),
        sa.CheckConstraint("jsonb_typeof(limits) = 'object'", name="plans_limits_object"),
    )
    add_audit_triggers("plans", log=False)  # stamped; history is in platform_audit_log

    # One active subscription per school. A school table (RLS + audit) with no fss_app grant.
    op.create_table(
        "subscriptions",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("plan_id", sa.Uuid, nullable=False),
        sa.Column("status", sa.Text, server_default="active", nullable=False),
        sa.Column("starts_on", sa.Date, server_default=sa.text("current_date"), nullable=False),
        sa.Column("ends_on", sa.Date, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.ForeignKeyConstraint(["plan_id"], ["plans.id"]),
        sa.CheckConstraint("status IN ('active', 'ended')", name="subscriptions_status"),
    )
    op.create_index(
        "subscriptions_one_active",
        "subscriptions",
        ["tenant_id"],
        unique=True,
        postgresql_where="status = 'active'",
    )
    enable_rls("subscriptions")
    add_audit_triggers("subscriptions")

    # Append-only platform history (R9.10). No tenant_id column on purpose: it outlives
    # schools and is not school data; fss_app has no access at all.
    op.create_table(
        "platform_audit_log",
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column(
            "at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("actor_id", sa.Uuid, nullable=False),
        sa.Column("actor_email", sa.Text, nullable=False),
        sa.Column("action", sa.Text, nullable=False),
        sa.Column("target_tenant_id", sa.Uuid, nullable=True),  # no FK: history outlives schools
        sa.Column("target", sa.Text, nullable=True),
        sa.Column("before", postgresql.JSONB, nullable=True),
        sa.Column("after", postgresql.JSONB, nullable=True),
        sa.Column("reason", sa.Text, nullable=True),
        sa.Column("ip", postgresql.INET, nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("platform_audit_log_target", "platform_audit_log", ["target_tenant_id", "at"])

    for table, privileges in GRANTS.items():
        op.execute(f"GRANT {', '.join(privileges)} ON {table} TO {PLATFORM_ROLE}")


def downgrade() -> None:
    op.drop_table("platform_audit_log")
    op.drop_table("subscriptions")
    op.drop_table("plans")
    op.drop_table("super_admins")
    for table, privileges in GRANTS.items():
        if table in (
            "tenants",
            "tenant_domains",
            "tenant_branding",
            "tenant_modules",
            "branches",
            "academic_sessions",
            "roles",
            "role_permissions",
            "user_roles",
            "users",
            "feature_flags",
            "feature_flag_tenants",
        ):
            op.execute(f"REVOKE {', '.join(privileges)} ON {table} FROM {PLATFORM_ROLE}")
