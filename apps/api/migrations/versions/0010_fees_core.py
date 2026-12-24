"""Fees core (M4): heads, class fees, monthly challans, payments and allocations.

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-24

docs/DB-ARCHITECTURE.md §6.5 and §6.7, RULES R4. Omitted until used: student_fee_adjustments,
late_fee_rules, family challans, proof uploads. Paid / balance / status are never stored.

The ledger rules live here, not only in Python:
- fss_app has no DELETE on any fee table and no UPDATE on items, payments or allocations. On
  challans it may update only the void columns, and a trigger lets that happen once, on an
  unpaid challan, with a reason.
- A challan's total equals the sum of its items (checked at commit), so items cannot be added
  to an issued challan.
- A payment's allocations add up to its amount and have its sign (checked at commit), so
  nothing can be allocated to it later.
- A challan's allocations stay between 0 and its total; the challan row is locked while that
  is checked, so parallel payments cannot over-pay it.
- A reversal mirrors its original exactly and there is at most one per payment.

Also the permission `fees.reverse`, given to the existing admin and principal system roles.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MIGRATION_ACTOR = "00000000-0000-0000-0000-00000000005e"

_TABLES = (
    "fee_heads",
    "fee_structures",
    "fee_challans",
    "fee_challan_items",
    "payments",
    "payment_allocations",
)


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def _money(name: str = "amount_minor") -> sa.Column[object]:
    return sa.Column(name, sa.BigInteger, nullable=False)


def _fk(column: str, target: str, ondelete: str | None = None) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column], [f"{target}.tenant_id", f"{target}.id"], ondelete=ondelete
    )


def upgrade() -> None:
    op.create_table(
        "fee_heads",
        tenant_id_column(),
        _id(),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("kind", sa.Text, server_default="primary", nullable=False),
        sa.Column("frequency", sa.Text, server_default="monthly", nullable=False),
        sa.Column("is_active", sa.Boolean, server_default=sa.true(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint("length(name) BETWEEN 1 AND 100", name="fee_heads_name_length"),
        sa.CheckConstraint("kind IN ('primary', 'additional')", name="fee_heads_kind"),
        sa.CheckConstraint(
            "frequency IN ('monthly', 'quarterly', 'annual', 'one_time')",
            name="fee_heads_frequency",
        ),
    )
    op.execute("CREATE UNIQUE INDEX fee_heads_name_key ON fee_heads (tenant_id, lower(name))")
    tenant_table("fee_heads", "SELECT", "INSERT", "UPDATE")

    op.create_table(
        "fee_structures",
        tenant_id_column(),
        _id(),
        sa.Column("session_id", sa.Uuid, nullable=False),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("fee_head_id", sa.Uuid, nullable=False),
        _money(),  # 0 = this class is not charged this head (there is no DELETE)
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("session_id", "academic_sessions"),
        # configuration, not ledger: goes with a class that is otherwise free to be deleted
        _fk("class_id", "classes", ondelete="CASCADE"),
        _fk("fee_head_id", "fee_heads"),
        sa.UniqueConstraint(
            "tenant_id", "session_id", "class_id", "fee_head_id", name="fee_structures_key"
        ),
        sa.CheckConstraint("amount_minor >= 0", name="fee_structures_amount"),
    )
    tenant_table("fee_structures", "SELECT", "INSERT", "UPDATE")

    op.create_table(
        "fee_challans",
        tenant_id_column(),
        _id(),
        sa.Column("challan_no", sa.Text, nullable=False),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("session_id", sa.Uuid, nullable=False),
        sa.Column("section_id", sa.Uuid, nullable=False),  # class/section at issue
        sa.Column("period", sa.Text, nullable=False),  # yyyy-mm
        sa.Column("issue_date", sa.Date, nullable=False),
        sa.Column("due_date", sa.Date, nullable=False),
        _money("total_minor"),
        sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("voided_by", sa.Uuid, nullable=True),
        sa.Column("void_reason", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("student_id", "students"),
        _fk("session_id", "academic_sessions"),
        _fk("section_id", "sections"),
        _fk("voided_by", "users"),
        sa.UniqueConstraint("tenant_id", "challan_no", name="fee_challans_no_key"),
        sa.CheckConstraint(
            "period ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$'", name="fee_challans_period"
        ),
        sa.CheckConstraint("due_date >= issue_date", name="fee_challans_dates"),
        sa.CheckConstraint("total_minor > 0", name="fee_challans_total"),
        sa.CheckConstraint(
            "num_nonnulls(voided_at, voided_by, void_reason) IN (0, 3)"
            " AND (void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 1 AND 500)",
            name="fee_challans_void",
        ),
    )
    op.create_index(
        "fee_challans_one_per_month",
        "fee_challans",
        ["tenant_id", "student_id", "period"],
        unique=True,
        postgresql_where=sa.text("voided_at IS NULL"),
    )
    op.create_index("fee_challans_period_idx", "fee_challans", ["tenant_id", "period"])
    op.create_index("fee_challans_student", "fee_challans", ["tenant_id", "student_id"])
    tenant_table("fee_challans", "SELECT", "INSERT")
    op.execute("GRANT UPDATE (voided_at, voided_by, void_reason) ON fee_challans TO fss_app")

    op.create_table(
        "fee_challan_items",
        tenant_id_column(),
        _id(),
        sa.Column("challan_id", sa.Uuid, nullable=False),
        sa.Column("fee_head_id", sa.Uuid, nullable=False),
        sa.Column("description", sa.Text, nullable=False),  # head name copied at issue
        _money(),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("challan_id", "fee_challans"),
        _fk("fee_head_id", "fee_heads"),
        sa.UniqueConstraint("tenant_id", "challan_id", "fee_head_id", name="fee_items_head_key"),
        sa.CheckConstraint("amount_minor > 0", name="fee_items_amount"),
    )
    tenant_table("fee_challan_items", "SELECT", "INSERT")

    op.create_table(
        "payments",
        tenant_id_column(),
        _id(),
        sa.Column("receipt_no", sa.Text, nullable=False),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("method", sa.Text, nullable=False),
        _money(),  # negative on a reversal
        sa.Column(
            "received_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("received_by", sa.Uuid, nullable=False),
        sa.Column("reference", sa.Text, nullable=True),
        sa.Column("reverses_payment_id", sa.Uuid, nullable=True),
        sa.Column("reason", sa.Text, nullable=True),
        sa.Column("idempotency_key", sa.Uuid, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("student_id", "students"),
        _fk("received_by", "users"),
        _fk("reverses_payment_id", "payments"),
        sa.UniqueConstraint("tenant_id", "receipt_no", name="payments_receipt_key"),
        sa.UniqueConstraint("tenant_id", "idempotency_key", name="payments_idempotency_key"),
        sa.UniqueConstraint("tenant_id", "reverses_payment_id", name="payments_one_reversal"),
        sa.CheckConstraint("method IN ('cash', 'bank')", name="payments_method"),
        sa.CheckConstraint(
            "CASE WHEN reverses_payment_id IS NULL"
            " THEN amount_minor > 0 AND reason IS NULL AND idempotency_key IS NOT NULL"
            "   AND (method <> 'bank' OR coalesce(length(btrim(reference)), 0) > 0)"
            " ELSE amount_minor < 0 AND coalesce(length(btrim(reason)), 0) BETWEEN 1 AND 500 END",
            name="payments_kind",
        ),
    )
    op.create_index("payments_student", "payments", ["tenant_id", "student_id"])
    op.create_index("payments_received", "payments", ["tenant_id", "received_at"])
    tenant_table("payments", "SELECT", "INSERT")

    op.create_table(
        "payment_allocations",
        tenant_id_column(),
        _id(),
        sa.Column("payment_id", sa.Uuid, nullable=False),
        sa.Column("challan_id", sa.Uuid, nullable=False),
        _money(),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("payment_id", "payments"),
        _fk("challan_id", "fee_challans"),
        sa.UniqueConstraint(
            "tenant_id", "payment_id", "challan_id", name="payment_allocations_key"
        ),
        sa.CheckConstraint("amount_minor <> 0", name="payment_allocations_amount"),
    )
    op.create_index(
        "payment_allocations_challan", "payment_allocations", ["tenant_id", "challan_id"]
    )
    tenant_table("payment_allocations", "SELECT", "INSERT")

    _ledger_triggers()
    _reverse_permission()


def _function(name: str, body: str) -> None:
    op.execute(
        f"CREATE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql"
        f" SET search_path = pg_catalog AS $$ {body} $$"
    )


def _ledger_triggers() -> None:
    # Challans: born open; afterwards only the void columns change, once, while unpaid.
    _function(
        "fee_challan_guard",
        """
        BEGIN
          IF TG_OP = 'INSERT' THEN
            IF NEW.voided_at IS NOT NULL THEN
              RAISE EXCEPTION 'a challan cannot be issued already void'
                USING ERRCODE = 'check_violation';
            END IF;
            RETURN NEW;
          END IF;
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
        """,
    )
    op.execute(
        "CREATE TRIGGER fee_challan_guard BEFORE INSERT OR UPDATE ON fee_challans"
        " FOR EACH ROW EXECUTE FUNCTION fee_challan_guard()"
    )

    # total_minor = sum(items), checked at commit.
    _function(
        "fee_challan_total_check",
        """
        DECLARE
          cid uuid;
          expected bigint;
          actual bigint;
        BEGIN
          IF TG_TABLE_NAME = 'fee_challans' THEN cid := NEW.id; ELSE cid := NEW.challan_id; END IF;
          SELECT total_minor INTO expected FROM public.fee_challans
            WHERE tenant_id = NEW.tenant_id AND id = cid;
          SELECT sum(amount_minor) INTO actual FROM public.fee_challan_items
            WHERE tenant_id = NEW.tenant_id AND challan_id = cid;
          IF expected IS NULL OR actual IS DISTINCT FROM expected THEN
            RAISE EXCEPTION 'fee_ledger: challan total does not match its items'
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NULL;
        END
        """,
    )
    for table in ("fee_challans", "fee_challan_items"):
        op.execute(
            f"CREATE CONSTRAINT TRIGGER fee_challan_total AFTER INSERT ON {table}"
            " DEFERRABLE INITIALLY DEFERRED FOR EACH ROW"
            " EXECUTE FUNCTION fee_challan_total_check()"
        )

    # Payments by the app are stamped with the real time and user (no backdating; the owner
    # role, used by the dev seed, may set them). A reversal mirrors one original payment.
    _function(
        "payment_guard",
        """
        BEGIN
          IF current_user = 'fss_app' THEN
            NEW.received_at := now();
            NEW.received_by := nullif(current_setting('app.user_id', true), '')::uuid;
          END IF;
          IF NEW.reverses_payment_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM public.payments p
            WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.reverses_payment_id
              AND p.reverses_payment_id IS NULL AND p.student_id = NEW.student_id
              AND p.method = NEW.method AND p.amount_minor = -NEW.amount_minor
          ) THEN
            RAISE EXCEPTION 'fee_ledger: a reversal must mirror an original payment'
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NEW;
        END
        """,
    )
    op.execute(
        "CREATE TRIGGER payment_guard BEFORE INSERT ON payments"
        " FOR EACH ROW EXECUTE FUNCTION payment_guard()"
    )

    # Each allocation: same student, same sign, challan not void, 0 <= paid <= total.
    # Read committed only: the sum must be read after the row lock is held.
    _function(
        "payment_allocation_guard",
        """
        DECLARE
          pay record;
          challan record;
          paid numeric;
        BEGIN
          IF current_setting('transaction_isolation') <> 'read committed' THEN
            RAISE EXCEPTION 'fee_ledger: allocations need read committed isolation'
              USING ERRCODE = 'check_violation';
          END IF;
          SELECT student_id, amount_minor, reverses_payment_id INTO pay FROM public.payments
            WHERE tenant_id = NEW.tenant_id AND id = NEW.payment_id;
          SELECT student_id, total_minor, voided_at INTO challan FROM public.fee_challans
            WHERE tenant_id = NEW.tenant_id AND id = NEW.challan_id FOR UPDATE;
          IF pay.student_id IS DISTINCT FROM challan.student_id THEN
            RAISE EXCEPTION 'fee_ledger: the challan belongs to another student'
              USING ERRCODE = 'check_violation';
          END IF;
          IF challan.voided_at IS NOT NULL THEN
            RAISE EXCEPTION 'fee_ledger: the challan is void' USING ERRCODE = 'check_violation';
          END IF;
          IF sign(NEW.amount_minor) <> sign(pay.amount_minor) THEN
            RAISE EXCEPTION 'fee_ledger: allocation and payment signs differ'
              USING ERRCODE = 'check_violation';
          END IF;
          IF pay.reverses_payment_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM public.payment_allocations a
            WHERE a.tenant_id = NEW.tenant_id AND a.payment_id = pay.reverses_payment_id
              AND a.challan_id = NEW.challan_id AND a.amount_minor = -NEW.amount_minor
          ) THEN
            RAISE EXCEPTION 'fee_ledger: a reversal must mirror the original allocations'
              USING ERRCODE = 'check_violation';
          END IF;
          SELECT coalesce(sum(amount_minor), 0) INTO paid FROM public.payment_allocations
            WHERE tenant_id = NEW.tenant_id AND challan_id = NEW.challan_id;
          IF paid + NEW.amount_minor < 0 OR paid + NEW.amount_minor > challan.total_minor THEN
            RAISE EXCEPTION 'fee_ledger: the challan would be over-paid or negative'
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NEW;
        END
        """,
    )
    op.execute(
        "CREATE TRIGGER payment_allocation_guard BEFORE INSERT ON payment_allocations"
        " FOR EACH ROW EXECUTE FUNCTION payment_allocation_guard()"
    )

    # Allocations of a payment add up to its amount, checked at commit.
    _function(
        "payment_sum_check",
        """
        DECLARE
          pid uuid;
          expected bigint;
          actual numeric;
        BEGIN
          IF TG_TABLE_NAME = 'payments' THEN pid := NEW.id; ELSE pid := NEW.payment_id; END IF;
          SELECT amount_minor INTO expected FROM public.payments
            WHERE tenant_id = NEW.tenant_id AND id = pid;
          SELECT coalesce(sum(amount_minor), 0) INTO actual FROM public.payment_allocations
            WHERE tenant_id = NEW.tenant_id AND payment_id = pid;
          IF expected IS NULL OR actual <> expected THEN
            RAISE EXCEPTION 'fee_ledger: allocations do not add up to the payment'
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NULL;
        END
        """,
    )
    for table in ("payments", "payment_allocations"):
        op.execute(
            f"CREATE CONSTRAINT TRIGGER payment_sum AFTER INSERT ON {table}"
            " DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_sum_check()"
        )


def _reverse_permission() -> None:
    op.drop_constraint("role_permissions_format", "role_permissions")
    op.create_check_constraint(
        "role_permissions_format",
        "role_permissions",
        "permission_key ~ '^[a-z]+\\.(view|manage|reverse)$'",
    )
    # Existing schools: admin, and a principal who still manages fees. The owner is bound by
    # FORCE RLS, so set each school's context.
    bind = op.get_bind()
    tenant_ids = [r[0] for r in bind.execute(sa.text("SELECT id FROM tenants"))]
    for tid in tenant_ids:
        bind.execute(
            sa.text(
                "SELECT set_config('app.tenant_id', :t, true), set_config('app.user_id', :u, true)"
            ),
            {"t": str(tid), "u": MIGRATION_ACTOR},
        )
        bind.execute(
            sa.text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " SELECT r.id, 'fees.reverse' FROM roles r WHERE r.is_system AND (r.key = 'admin'"
                " OR (r.key = 'principal' AND EXISTS (SELECT 1 FROM role_permissions p"
                "   WHERE p.role_id = r.id AND p.permission_key = 'fees.manage')))"
                " ON CONFLICT DO NOTHING"
            )
        )


def downgrade() -> None:
    for table in reversed(_TABLES):
        op.drop_table(table)
    for name in (
        "fee_challan_guard",
        "fee_challan_total_check",
        "payment_guard",
        "payment_allocation_guard",
        "payment_sum_check",
    ):
        op.execute(f"DROP FUNCTION {name}()")
    # The wider permission format and any fees.reverse rows stay: backward compatible.
