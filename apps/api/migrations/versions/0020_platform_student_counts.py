"""Super Admin student counts against the plan's limit (RULES R11.1).

Revision ID: 0020
Revises: 0019a
Create Date: 2026-12-25

fss_platform may read only which school a student row belongs to and its status, enough to
count active students and nothing about who they are (the pattern of 0015 on fee checks). It
already has BYPASSRLS, so no policy is needed.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0020"
down_revision: str | None = "0019a"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("GRANT SELECT (tenant_id, status) ON students TO fss_platform")


def downgrade() -> None:
    op.execute("REVOKE SELECT (tenant_id, status) ON students FROM fss_platform")
