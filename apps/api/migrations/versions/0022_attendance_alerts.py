"""Attendance alerts to parents by Web Push (M3): phones, the queue, the school's undo window.

Revision ID: 0022
Revises: 0021
Create Date: 2026-12-26

Feature flag `attendance_alerts`, off for every school. push_subscriptions and attendance_alerts
are stamped but not copied to audit_log: the first holds the phone's secret address and keys,
the second is a queue the worker rewrites all day.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0022"
down_revision: str | None = "0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(["tenant_id", column], [f"{target}.tenant_id", f"{target}.id"])


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column(
            "mute_present_alerts", sa.Boolean, server_default=sa.text("false"), nullable=False
        ),
    )

    op.create_table(
        "push_subscriptions",
        tenant_id_column(),
        _id(),
        sa.Column("user_id", sa.Uuid, nullable=False),
        # users.token_version when turned on: a reset or disable ends it
        sa.Column("token_version", sa.Integer, nullable=False),
        sa.Column("endpoint", sa.Text, nullable=False),
        sa.Column("endpoint_hash", sa.Text, nullable=False),
        sa.Column("p256dh", sa.Text, nullable=False),
        sa.Column("auth", sa.Text, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("user_id", "users"),
        sa.UniqueConstraint("tenant_id", "endpoint_hash", name="push_subscriptions_endpoint_key"),
    )
    op.create_index("push_subscriptions_user", "push_subscriptions", ["tenant_id", "user_id"])
    tenant_table("push_subscriptions", "SELECT", "INSERT", "UPDATE", "DELETE", log=False)

    op.create_table(
        "attendance_alerts",  # one per child, day and parent login
        tenant_id_column(),
        _id(),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("date", sa.Date, nullable=False),
        sa.Column("user_id", sa.Uuid, nullable=False),
        sa.Column("status", sa.Text, nullable=False),  # as last saved
        sa.Column("sent_status", sa.Text, nullable=True),  # what this parent was last told
        sa.Column("state", sa.Text, server_default="pending", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer, server_default=sa.text("0"), nullable=False),
        sa.Column("claim", sa.Uuid, nullable=True),
        sa.Column("claimed_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("student_id", "students"),
        _fk("user_id", "users"),
        sa.UniqueConstraint(
            "tenant_id", "student_id", "date", "user_id", name="attendance_alerts_day_key"
        ),
        sa.CheckConstraint(
            "status IN ('P', 'A', 'L', 'LV', 'HD') AND sent_status IN ('P', 'A', 'L', 'LV', 'HD')",
            name="attendance_alerts_status",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sent', 'failed', 'no_phone', 'skipped', 'expired')",
            name="attendance_alerts_state",
        ),
    )
    op.create_index(
        "attendance_alerts_due",
        "attendance_alerts",
        ["tenant_id", "date", "due_at"],
        postgresql_where=sa.text("state = 'pending'"),
    )
    # the office's day view and the nightly removal of rows older than 90 days
    op.create_index("attendance_alerts_date", "attendance_alerts", ["tenant_id", "date"])
    tenant_table("attendance_alerts", "SELECT", "INSERT", "UPDATE", "DELETE", log=False)

    op.create_table(
        "attendance_settings",
        tenant_id_column(),
        sa.Column("undo_minutes", sa.Integer, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint("undo_minutes BETWEEN 0 AND 30", name="attendance_settings_undo"),
    )
    tenant_table("attendance_settings", "SELECT", "INSERT", "UPDATE")

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('attendance_alerts', 'off',"
        " 'Attendance alerts to parents (push notifications)') ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays (pilot lists point at it); unused code ignores it.
    op.drop_table("attendance_settings")
    op.drop_table("attendance_alerts")
    op.drop_table("push_subscriptions")
    op.drop_column("users", "mute_present_alerts")
