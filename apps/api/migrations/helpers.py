"""Reusable tenant-table pattern for Alembic migrations.

RULES R1, R3; docs/DB-ARCHITECTURE.md §3 and §6.7.

Every new school-data table:

    op.create_table(
        "things",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        ...,
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
    )
    tenant_table("things", "SELECT", "INSERT", "UPDATE")

The test `tests/test_tenant_isolation.py::test_every_tenant_table_has_forced_rls` fails if a
table with a `tenant_id` column skips this.
"""

import sqlalchemy as sa
from alembic import op

APP_ROLE = "fss_app"

# Missing or empty setting -> NULL -> the policy matches no rows (fail closed). The nullif
# matters: after a transaction-local set_config, the setting reads '' (not NULL) on that
# pooled connection, and ''::uuid would raise instead of hiding rows.
CURRENT_TENANT = "nullif(current_setting('app.tenant_id', true), '')::uuid"


def tenant_id_column() -> sa.Column[object]:
    """`tenant_id uuid NOT NULL` defaulting from the request's tenant context."""
    return sa.Column("tenant_id", sa.Uuid, server_default=sa.text(CURRENT_TENANT), nullable=False)


def audit_columns() -> list[sa.Column[object]]:
    """created_*/updated_* columns. Values are always set by the `audit_stamp` trigger."""
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by", sa.Uuid, nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_by", sa.Uuid, nullable=False),
    ]


def enable_rls(table: str, key: str = "tenant_id") -> None:
    """ENABLE + FORCE RLS and the tenant_isolation policy on `key` (USING and WITH CHECK)."""
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY tenant_isolation ON {table}"
        f" USING ({key} = {CURRENT_TENANT}) WITH CHECK ({key} = {CURRENT_TENANT})"
    )


def add_audit_triggers(table: str, key: str = "tenant_id", log: bool = True) -> None:
    """Stamp audit columns (rejects writes without app.user_id); optionally write audit_log."""
    op.execute(
        f"CREATE TRIGGER audit_stamp BEFORE INSERT OR UPDATE OR DELETE ON {table}"
        " FOR EACH ROW EXECUTE FUNCTION audit_stamp()"
    )
    if log:
        op.execute(
            f"CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON {table}"
            f" FOR EACH ROW EXECUTE FUNCTION audit_log_row('{key}')"
        )


def grant_app(table: str, *privileges: str) -> None:
    """Explicit grants only; fss_app gets nothing by default."""
    if privileges:
        op.execute(f"GRANT {', '.join(privileges)} ON {table} TO {APP_ROLE}")


def tenant_table(table: str, *privileges: str, log: bool = True) -> None:
    """The full pattern for a school-data table: RLS, audit triggers, grants."""
    enable_rls(table)
    add_audit_triggers(table, log=log)
    grant_app(table, *privileges)
