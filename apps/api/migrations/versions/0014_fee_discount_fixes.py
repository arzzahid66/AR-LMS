"""Security fixes on discounts (m4-fees-discounts S1, S3).

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-24

- S1: no automatic approval for the person who last changed the school's limit; otherwise they
  could raise it, approve their own request and put it back. `fee_settings.updated_by` must
  therefore name who set the value: an update that does not change the value is skipped.
- S3: a discount line needs the charge line of its fee head on the same challan.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The bodies from 0013, with a placeholder where each new check goes.
_ADJUSTMENT = """
DECLARE
  actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  fixed_columns text[] := string_to_array(
    'status, decided_by, decided_at, decision_reason, ended_by, ended_at, end_reason, '
    'updated_at, updated_by', ', ');
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'fee_discount: discounts need read committed isolation'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('pending', 'approved') THEN
      RAISE EXCEPTION 'fee_discount: a new discount is pending or approved'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.requested_by := actor;
    NEW.requested_at := now();
    NEW.decided_by := NULL;
    NEW.decided_at := CASE WHEN NEW.status = 'approved' THEN now() END;
    NEW.decision_reason := NULL;
    PERFORM pg_advisory_xact_lock(hashtextextended(
      concat(NEW.tenant_id, NEW.student_id, NEW.fee_head_id), 0));
    IF EXISTS (
      SELECT 1 FROM public.student_fee_adjustments a
      WHERE a.tenant_id = NEW.tenant_id AND a.student_id = NEW.student_id
        AND a.fee_head_id = NEW.fee_head_id AND a.status IN ('pending', 'approved')
        AND a.first_period <= NEW.last_period AND a.last_period >= NEW.first_period
    ) THEN
      RAISE EXCEPTION 'fee_discount: another discount covers these months'
        USING ERRCODE = 'exclusion_violation';
    END IF;
    IF NEW.status = 'approved' AND (NOT public.fee_discount_within_limit(
      NEW.student_id, NEW.fee_head_id, NEW.type, NEW.value
    )__SELF__) THEN
      RAISE EXCEPTION 'fee_discount: above the limit, approval is needed'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF to_jsonb(NEW) - fixed_columns <> to_jsonb(OLD) - fixed_columns THEN
    RAISE EXCEPTION 'fee_discount: the terms of a discount cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') THEN
    IF actor = OLD.requested_by THEN
      RAISE EXCEPTION 'fee_discount: nobody decides their own request'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.decision_reason IS NULL THEN
      RAISE EXCEPTION 'fee_discount: a decision needs a reason'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.decided_by := actor;
    NEW.decided_at := now();
  ELSIF OLD.status IN ('pending', 'approved') AND NEW.status = 'ended' THEN
    NEW.decided_by := OLD.decided_by;
    NEW.decided_at := OLD.decided_at;
    NEW.decision_reason := OLD.decision_reason;
    NEW.ended_by := actor;
    NEW.ended_at := now();
  ELSE
    RAISE EXCEPTION 'fee_discount: this change of status is not allowed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
"""

_LINE = """
DECLARE
  challan record;
  adj record;
  charge bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'fee_discount: discount lines need read committed isolation'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT student_id, period, created_at INTO challan FROM public.fee_challans
    WHERE tenant_id = NEW.tenant_id AND id = NEW.challan_id;
  SELECT * INTO adj FROM public.student_fee_adjustments
    WHERE tenant_id = NEW.tenant_id AND id = NEW.adjustment_id FOR SHARE;
  SELECT amount_minor INTO charge FROM public.fee_challan_items
    WHERE tenant_id = NEW.tenant_id AND challan_id = NEW.challan_id
      AND fee_head_id = NEW.fee_head_id AND adjustment_id IS NULL;
  IF challan.created_at IS DISTINCT FROM now()
     OR adj.status IS DISTINCT FROM 'approved'
     OR adj.student_id IS DISTINCT FROM challan.student_id
     OR adj.fee_head_id IS DISTINCT FROM NEW.fee_head_id
     OR challan.period NOT BETWEEN adj.first_period AND adj.last_period
     OR (adj.type = 'fixed' AND adj.decided_by IS NULL
         AND NOT public.fee_discount_within_limit(
           adj.student_id, adj.fee_head_id, adj.type, adj.value))
__CHARGE__     OR NEW.amount_minor IS DISTINCT FROM -(CASE adj.type
          WHEN 'percent' THEN charge * adj.value / 100
          WHEN 'fixed' THEN least(adj.value, charge)
          ELSE charge END)
  THEN
    RAISE EXCEPTION 'fee_discount: the line does not match an approved discount'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
"""

_NOT_OWN_LIMIT = " OR EXISTS (SELECT 1 FROM public.fee_settings s WHERE s.updated_by = actor)"
_NEEDS_CHARGE = "     OR charge IS NULL\n"


def _replace(name: str, body: str) -> None:
    op.execute(
        f"CREATE OR REPLACE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql"
        f" SET search_path = pg_catalog AS $$ {body} $$"
    )


def upgrade() -> None:
    _replace("fee_adjustment_guard", _ADJUSTMENT.replace("__SELF__", _NOT_OWN_LIMIT))
    _replace("fee_discount_line_guard", _LINE.replace("__CHARGE__", _NEEDS_CHARGE))
    op.execute(
        "CREATE FUNCTION fee_settings_guard() RETURNS trigger LANGUAGE plpgsql"
        " SET search_path = pg_catalog AS $$ BEGIN"
        " IF NEW.discount_limit_pct = OLD.discount_limit_pct THEN RETURN NULL; END IF;"
        " RETURN NEW; END $$"
    )
    op.execute(
        "CREATE TRIGGER fee_settings_guard BEFORE UPDATE ON fee_settings"
        " FOR EACH ROW EXECUTE FUNCTION fee_settings_guard()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER fee_settings_guard ON fee_settings")
    op.execute("DROP FUNCTION fee_settings_guard()")
    _replace("fee_adjustment_guard", _ADJUSTMENT.replace("__SELF__", ""))
    _replace("fee_discount_line_guard", _LINE.replace("__CHARGE__", ""))
