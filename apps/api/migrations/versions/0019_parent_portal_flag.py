"""Feature flag `parent_portal`, off for every school (RULES R9.4).

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-25

No schema change: guardians.user_id exists since 0008.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0019"
down_revision: str | None = "0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def upgrade() -> None:
    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('parent_portal', 'off',"
        " 'Parent logins and the parent portal') ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # Expand-only: the row stays (pilot lists point at it); unused code ignores it.
    pass
