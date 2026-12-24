"""Voiding a challan needs read committed isolation (security M4 S1).

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-24

The void check sums the challan's allocations. A REPEATABLE READ transaction keeps its old
snapshot, so it could miss a payment committed meanwhile and void a paid challan. Allocations
already require read committed; the void now does too. The other ledger triggers only read
rows written together with the row being checked, or immutable ones, so they have no such gap.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ISOLATION_CHECK = """
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'fee_ledger: voiding needs read committed isolation'
      USING ERRCODE = 'check_violation';
  END IF;"""

# The body from 0010, with a placeholder where the new check goes.
_BODY = """
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.voided_at IS NOT NULL THEN
      RAISE EXCEPTION 'a challan cannot be issued already void'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;__ISOLATION__
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'fee_ledger: a void challan cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.void_reason IS NULL
     OR to_jsonb(NEW) - '{voided_at,voided_by,void_reason,updated_at,updated_by}'::text[]
     <> to_jsonb(OLD) - '{voided_at,voided_by,void_reason,updated_at,updated_by}'::text[]
  THEN
    RAISE EXCEPTION 'fee_ledger: an issued challan can only be voided, with a reason'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT coalesce(sum(a.amount_minor), 0) FROM public.payment_allocations a
      WHERE a.tenant_id = OLD.tenant_id AND a.challan_id = OLD.id) <> 0 THEN
    RAISE EXCEPTION 'fee_ledger: only an unpaid challan can be voided'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.voided_at := now();
  NEW.voided_by := nullif(current_setting('app.user_id', true), '')::uuid;
  RETURN NEW;
END
"""


def _replace(isolation: str) -> None:
    op.execute(
        "CREATE OR REPLACE FUNCTION fee_challan_guard() RETURNS trigger LANGUAGE plpgsql"
        f" SET search_path = pg_catalog AS $$ {_BODY.replace('__ISOLATION__', isolation)} $$"
    )


def upgrade() -> None:
    _replace(_ISOLATION_CHECK)


def downgrade() -> None:
    _replace("")
