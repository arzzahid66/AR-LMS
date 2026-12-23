"""Users and auth tokens: users, refresh_tokens, password_reset_tokens (school tables).

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Per-school logins (R2.1): the same username in two schools is two different people.
    op.create_table(
        "users",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("username", sa.Text, nullable=False),
        sa.Column("email", sa.Text, nullable=True),
        sa.Column("phone", sa.Text, nullable=True),
        sa.Column("password_hash", sa.Text, nullable=False),  # argon2id only (R2.4)
        sa.Column("status", sa.Text, server_default="active", nullable=False),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("must_change_password", sa.Boolean, server_default=sa.false(), nullable=False),
        sa.Column("failed_login_count", sa.Integer, server_default="0", nullable=False),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        # Bumped on password change/reset: access tokens carry it, older ones stop working.
        sa.Column("token_version", sa.Integer, server_default="0", nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint("status IN ('active', 'disabled')", name="users_status"),
        sa.CheckConstraint("username ~ '^[A-Za-z0-9._@-]{1,64}$'", name="users_username_format"),
        sa.CheckConstraint("password_hash LIKE '$argon2id$%'", name="users_password_argon2id"),
    )
    # Case-insensitive, unique per school only.
    op.execute("CREATE UNIQUE INDEX users_username_key ON users (tenant_id, lower(username))")
    # No audit_log trigger: the row holds password_hash, which must never be copied into
    # the append-only log. Audit columns are still stamped. (User-change history with
    # redaction comes with roles.)
    tenant_table("users", "SELECT", "INSERT", "UPDATE", log=False)

    # Opaque refresh tokens, stored as SHA-256 hex only; rotated on every use.
    op.create_table(
        "refresh_tokens",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("user_id", sa.Uuid, nullable=False),
        sa.Column("token_hash", sa.Text, nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id", "user_id"], ["users.tenant_id", "users.id"]),
        sa.UniqueConstraint("tenant_id", "token_hash", name="refresh_tokens_hash_key"),
        sa.CheckConstraint("token_hash ~ '^[0-9a-f]{64}$'", name="refresh_tokens_hash_format"),
    )
    op.create_index("refresh_tokens_user", "refresh_tokens", ["tenant_id", "user_id"])
    tenant_table("refresh_tokens", "SELECT", "INSERT", "UPDATE", log=False)

    # One-time reset links (R2.4): hash only, at most 30 minutes, single use.
    op.create_table(
        "password_reset_tokens",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("user_id", sa.Uuid, nullable=False),
        sa.Column("token_hash", sa.Text, nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id", "user_id"], ["users.tenant_id", "users.id"]),
        sa.UniqueConstraint("tenant_id", "token_hash", name="password_reset_tokens_hash_key"),
        sa.CheckConstraint(
            "token_hash ~ '^[0-9a-f]{64}$'", name="password_reset_tokens_hash_format"
        ),
        # created_at is set by the BEFORE trigger, which runs before CHECKs.
        sa.CheckConstraint(
            "expires_at <= created_at + interval '30 minutes'",
            name="password_reset_tokens_max_30_min",
        ),
    )
    tenant_table("password_reset_tokens", "SELECT", "INSERT", "UPDATE", log=False)


def downgrade() -> None:
    op.drop_table("password_reset_tokens")
    op.drop_table("refresh_tokens")
    op.drop_table("users")
