"""Fee check results: fixes from the security review (m4-fees-integrity S1, S2).

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-24

- S1: a finding may name no record (a counter that does not match, an orphan row).
- S2: the database stamps a run's times for fss_app, so no forged row can date itself into the
  future and hide every later result.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint("fee_findings_record", "fee_integrity_findings")
    op.create_check_constraint(
        "fee_findings_record", "fee_integrity_findings", "num_nonnulls(challan_id, payment_id) <= 1"
    )
    op.execute(
        "CREATE FUNCTION fee_integrity_run_stamp() RETURNS trigger LANGUAGE plpgsql"
        " SET search_path = pg_catalog AS $$ BEGIN"
        " IF current_user = 'fss_app' THEN"
        " NEW.started_at := now(); NEW.finished_at := clock_timestamp();"
        " END IF; RETURN NEW; END $$"
    )
    op.execute(
        "CREATE TRIGGER fee_integrity_run_stamp BEFORE INSERT ON fee_integrity_runs"
        " FOR EACH ROW EXECUTE FUNCTION fee_integrity_run_stamp()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER fee_integrity_run_stamp ON fee_integrity_runs")
    op.execute("DROP FUNCTION fee_integrity_run_stamp()")
    op.drop_constraint("fee_findings_record", "fee_integrity_findings")
    # NOT VALID: run-level findings already recorded are history and stay
    op.execute(
        "ALTER TABLE fee_integrity_findings ADD CONSTRAINT fee_findings_record"
        " CHECK (num_nonnulls(challan_id, payment_id) = 1) NOT VALID"
    )
