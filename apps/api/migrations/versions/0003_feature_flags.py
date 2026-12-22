"""Feature flags: feature_flags (global) + feature_flag_tenants (pilot schools), read via a
SECURITY DEFINER function that returns only the current school's enabled flag keys.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import APP_ROLE, add_audit_triggers, audit_columns, tenant_table

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Global catalogue (RULES R9.4). No tenant data; fss_app gets no grant on it.
    # Rollout: off -> pilot (listed schools) -> general (all) -> retired (on for all; the
    # code path is permanent and the flag can be removed from code later).
    op.create_table(
        "feature_flags",
        sa.Column("key", sa.Text, nullable=False),
        sa.Column("stage", sa.Text, server_default="off", nullable=False),
        sa.Column("description", sa.Text, server_default="", nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("key"),
        sa.CheckConstraint(
            "stage IN ('off', 'pilot', 'general', 'retired')", name="feature_flags_stage"
        ),
        sa.CheckConstraint("key ~ '^[a-z][a-z0-9_]*$'", name="feature_flags_key_format"),
    )
    # Stamped (who changed it); no audit_log rows: audit_log is per school. The platform
    # audit log (R9.10) comes with the super-admin console in M1.
    add_audit_triggers("feature_flags", log=False)

    # Pilot schools per flag. A school table: RLS + audit like any other; no fss_app grant.
    op.create_table(
        "feature_flag_tenants",
        sa.Column("tenant_id", sa.Uuid, nullable=False),
        sa.Column("flag_key", sa.Text, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "flag_key"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.ForeignKeyConstraint(["flag_key"], ["feature_flags.key"]),
    )
    tenant_table("feature_flag_tenants")

    # The only way fss_app learns about flags: the enabled keys for the current school.
    # Runs as fss_owner; FORCE RLS on feature_flag_tenants still limits it to this school.
    op.execute(
        """
        CREATE FUNCTION enabled_feature_flags() RETURNS SETOF text
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
          SELECT f.key FROM public.feature_flags f
          WHERE f.stage IN ('general', 'retired')
             OR (f.stage = 'pilot' AND EXISTS (
                   SELECT 1 FROM public.feature_flag_tenants t
                   WHERE t.flag_key = f.key
                     AND t.tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid))
          ORDER BY f.key
        $$
        """
    )
    op.execute(f"GRANT EXECUTE ON FUNCTION enabled_feature_flags() TO {APP_ROLE}")


def downgrade() -> None:
    op.execute("DROP FUNCTION enabled_feature_flags()")
    op.drop_table("feature_flag_tenants")
    op.drop_table("feature_flags")
