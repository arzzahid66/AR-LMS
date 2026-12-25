"""The app may delete a guardian link (unlink a guardian from a child; audit_log keeps it).

Revision ID: 0019a
Revises: 0019
Create Date: 2026-12-25
"""

from collections.abc import Sequence

from alembic import op

from migrations.helpers import APP_ROLE

revision: str = "0019a"
down_revision: str | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(f"GRANT DELETE ON student_guardians TO {APP_ROLE}")


def downgrade() -> None:
    op.execute(f"REVOKE DELETE ON student_guardians FROM {APP_ROLE}")
