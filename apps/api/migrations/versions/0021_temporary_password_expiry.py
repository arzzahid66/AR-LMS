"""Temporary passwords of parent logins expire: the date on the user.

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-25

NULL = no expiry (every existing row, and any password the user chose).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users", sa.Column("temp_password_expires_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("users", "temp_password_expires_at")
