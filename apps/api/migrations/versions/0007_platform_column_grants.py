"""Column-level grants for fss_platform on users and super_admins (security L1).

Revision ID: 0007
Revises: 0006

fss_platform never needs users.password_hash back (onboarding only writes it), so SELECT on
users is limited to the columns the platform code reads, and UPDATE on super_admins to the
login counters. Table-wide SELECT/INSERT on users from 0006 is replaced by column grants.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ROLE = "fss_platform"
USERS_SELECT = "tenant_id, id, last_login_at"
USERS_INSERT = "tenant_id, username, email, password_hash, must_change_password"
ADMIN_UPDATE = (
    "failed_login_count, locked_until, last_totp_step, totp_confirmed_at,"
    " last_login_at, token_version"
)


def upgrade() -> None:
    op.execute(f"REVOKE SELECT, INSERT ON users FROM {ROLE}")
    op.execute(f"GRANT SELECT ({USERS_SELECT}) ON users TO {ROLE}")
    op.execute(f"GRANT INSERT ({USERS_INSERT}) ON users TO {ROLE}")
    op.execute(f"REVOKE UPDATE ON super_admins FROM {ROLE}")
    op.execute(f"GRANT UPDATE ({ADMIN_UPDATE}) ON super_admins TO {ROLE}")


def downgrade() -> None:
    op.execute(
        f"REVOKE SELECT ({USERS_SELECT}), INSERT ({USERS_INSERT}) ON users FROM {ROLE}"  # noqa: S608
    )
    op.execute(f"GRANT SELECT, INSERT ON users TO {ROLE}")
    op.execute(f"REVOKE UPDATE ({ADMIN_UPDATE}) ON super_admins FROM {ROLE}")
    op.execute(f"GRANT UPDATE ON super_admins TO {ROLE}")
