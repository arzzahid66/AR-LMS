"""Tenancy: control tables, RLS, audit stamping + audit_log, branches (sample tenant table).

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from migrations.helpers import (
    APP_ROLE,
    add_audit_triggers,
    audit_columns,
    enable_rls,
    grant_app,
    tenant_id_column,
    tenant_table,
)

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Functions are not executable by PUBLIC unless granted explicitly (security handoff #5).
    op.execute(
        "ALTER DEFAULT PRIVILEGES FOR ROLE fss_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC"
    )

    # UUIDv7 (time-ordered). Postgres 16 has no built-in; PG18's pg_catalog.uuidv7 will shadow it.
    op.execute(
        """
        CREATE FUNCTION uuidv7() RETURNS uuid
        LANGUAGE sql VOLATILE SET search_path = pg_catalog AS $$
          SELECT encode(
            set_bit(set_bit(
              overlay(uuid_send(gen_random_uuid())
                      PLACING substring(
                        int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
                        FROM 3)
                      FROM 1 FOR 6),
              52, 1), 53, 1),
            'hex')::uuid
        $$
        """
    )
    op.execute(f"GRANT EXECUTE ON FUNCTION uuidv7() TO {APP_ROLE}")

    # R3.1: audit columns come from app.user_id; any write (incl. DELETE) without it is rejected.
    op.execute(
        """
        CREATE FUNCTION audit_stamp() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        DECLARE
          uid uuid := nullif(current_setting('app.user_id', true), '')::uuid;
        BEGIN
          IF uid IS NULL THEN
            RAISE EXCEPTION 'app.user_id is not set: writes need an acting user'
              USING ERRCODE = 'insufficient_privilege';
          END IF;
          IF TG_OP = 'DELETE' THEN
            RETURN OLD;
          END IF;
          IF TG_OP = 'INSERT' THEN
            NEW.created_at := now();
            NEW.created_by := uid;
          ELSE
            NEW.created_at := OLD.created_at;
            NEW.created_by := OLD.created_by;
          END IF;
          NEW.updated_at := now();
          NEW.updated_by := uid;
          RETURN NEW;
        END
        $$
        """
    )

    # R3.2/R3.3: append-only history. fss_app gets NO privileges: rows are written only by
    # the audit_log_row() trigger (SECURITY DEFINER), so the app can't forge history.
    # A future History tab needs an RLS-scoped SELECT grant: an owner decision.
    op.create_table(
        "audit_log",
        sa.Column("tenant_id", sa.Uuid, nullable=False),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column(
            "at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("actor_user_id", sa.Uuid, nullable=False),
        sa.Column("action", sa.Text, nullable=False),
        sa.Column("table_name", sa.Text, nullable=False),
        sa.Column("row_id", sa.Text, nullable=True),
        sa.Column("before", postgresql.JSONB, nullable=True),
        sa.Column("after", postgresql.JSONB, nullable=True),
        sa.Column("ip", postgresql.INET, nullable=True),
        sa.Column("reason", sa.Text, nullable=True),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.CheckConstraint("action IN ('INSERT', 'UPDATE', 'DELETE')", name="audit_log_action"),
    )
    op.create_index("audit_log_entity", "audit_log", ["tenant_id", "table_name", "row_id"])
    enable_rls("audit_log")

    # SECURITY DEFINER (owner fss_owner, search_path pinned): the only way rows get into
    # audit_log. FORCE RLS still binds the owner, so WITH CHECK keeps rows in the current school.
    # fss_app can't call it directly (no EXECUTE; trigger functions aren't callable anyway)
    # and can't attach it to anything (no CREATE/TRIGGER rights).
    op.execute(
        """
        CREATE FUNCTION audit_log_row() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
        DECLARE
          old_row jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END;
          new_row jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END;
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

    # ---- Control tables (platform). RLS-scoped to the current tenant for fss_app. ----
    op.create_table(
        "tenants",
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("slug", sa.Text, nullable=False),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("status", sa.Text, server_default="trial", nullable=False),
        sa.Column("timezone", sa.Text, server_default="Asia/Karachi", nullable=False),
        sa.Column("currency", sa.CHAR(3), server_default="PKR", nullable=False),
        sa.Column("db_route", sa.Text, server_default="pool", nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("slug", name="tenants_slug_key"),
        sa.CheckConstraint("status IN ('trial', 'active', 'suspended')", name="tenants_status"),
        sa.CheckConstraint("slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'", name="tenants_slug_format"),
    )
    enable_rls("tenants", key="id")
    add_audit_triggers("tenants", key="id")
    grant_app("tenants", "SELECT")

    op.create_table(
        "tenant_domains",
        sa.Column("tenant_id", sa.Uuid, nullable=False),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("host", sa.Text, nullable=False),
        sa.Column("is_primary", sa.Boolean, server_default=sa.false(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.UniqueConstraint("host", name="tenant_domains_host_key"),
        sa.CheckConstraint("host = lower(host)", name="tenant_domains_host_lower"),
    )
    enable_rls("tenant_domains")
    add_audit_triggers("tenant_domains")
    # No grant: fss_app resolves hosts only through resolve_tenant() below.

    # Host -> tenant before any tenant is set. Owner-run (SECURITY DEFINER), returns only
    # id + status for one exact host. The owner may read these two routing tables (SELECT
    # policy below); the owner already owns them, so this widens nothing for fss_app.
    for table in ("tenants", "tenant_domains"):
        op.execute(f"CREATE POLICY owner_resolve ON {table} FOR SELECT TO fss_owner USING (true)")
    op.execute(
        """
        CREATE FUNCTION resolve_tenant(p_host text)
        RETURNS TABLE (tenant_id uuid, status text)
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
          SELECT t.id, t.status
          FROM public.tenant_domains d JOIN public.tenants t ON t.id = d.tenant_id
          WHERE d.host = lower(p_host)
        $$
        """
    )
    op.execute(f"GRANT EXECUTE ON FUNCTION resolve_tenant(text) TO {APP_ROLE}")

    op.create_table(
        "tenant_branding",
        sa.Column("tenant_id", sa.Uuid, nullable=False),
        sa.Column("short_name", sa.Text, nullable=False),
        sa.Column("logo_key", sa.Text, nullable=True),
        sa.Column("primary_color", sa.Text, nullable=False),
        sa.Column("primary_foreground_color", sa.Text, nullable=False),
        sa.Column("show_powered_by", sa.Boolean, server_default=sa.true(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint("primary_color ~ '^#[0-9a-fA-F]{6}$'", name="branding_primary_hex"),
        sa.CheckConstraint(
            "primary_foreground_color ~ '^#[0-9a-fA-F]{6}$'", name="branding_foreground_hex"
        ),
    )
    tenant_table("tenant_branding", "SELECT")

    op.create_table(
        "tenant_modules",
        sa.Column("tenant_id", sa.Uuid, nullable=False),
        sa.Column("module_key", sa.Text, nullable=False),
        sa.Column("enabled", sa.Boolean, server_default=sa.false(), nullable=False),
        sa.Column(
            "limits",
            postgresql.JSONB,
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("enabled_by", sa.Uuid, nullable=True),
        sa.Column("enabled_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "module_key"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
    )
    tenant_table("tenant_modules", "SELECT")

    # ---- Sample school-data table: proves the pattern end to end. ----
    op.create_table(
        "branches",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("address", sa.Text, nullable=True),
        sa.Column("is_main", sa.Boolean, server_default=sa.false(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
    )
    op.create_index(
        "branches_one_main", "branches", ["tenant_id"], unique=True, postgresql_where="is_main"
    )
    tenant_table("branches", "SELECT", "INSERT", "UPDATE")


def downgrade() -> None:
    for table in (
        "branches",
        "tenant_modules",
        "tenant_branding",
        "tenant_domains",
        "tenants",
        "audit_log",
    ):
        op.drop_table(table)
    op.execute("DROP FUNCTION resolve_tenant(text)")
    op.execute("DROP FUNCTION audit_log_row()")
    op.execute("DROP FUNCTION audit_stamp()")
    op.execute("DROP FUNCTION uuidv7()")
    op.execute("ALTER DEFAULT PRIVILEGES FOR ROLE fss_owner GRANT EXECUTE ON FUNCTIONS TO PUBLIC")
