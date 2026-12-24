"""Discounts with approval, and "previous balance" lines on challans (M4).

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-24

docs/DB-ARCHITECTURE.md §6.5, §6.7; RULES R4.4, R4.5.

Enforced here, not only in Python:
- A discount's terms never change. It moves pending -> approved | rejected | ended, and
  approved -> ended; who did it is stamped from app.user_id. No DELETE.
- Nobody approves or rejects their own request.
- A discount is born approved only if it is within the school's limit.
- At most one pending or approved discount per student, head and month (advisory lock).
- A discount line is negative, belongs to an approved discount of that student, head and month,
  is exactly the computed amount, and is written together with its challan.
- A previous-balance line is the source challan's balance at that moment, written together with
  the new challan. It is not part of total_minor.
- A challan's total may be 0 (fully discounted), never below.

Also the permissions `fees.waive` and `fees.approve` for existing schools.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MIGRATION_ACTOR = "00000000-0000-0000-0000-00000000005e"

_DECISION_COLUMNS = (
    "status, decided_by, decided_at, decision_reason, ended_by, ended_at, end_reason"
)


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(["tenant_id", column], [f"{target}.tenant_id", f"{target}.id"])


def upgrade() -> None:
    op.create_table(
        "fee_settings",  # one row per school; no row = limit 0
        tenant_id_column(),
        _id(),
        sa.Column("discount_limit_pct", sa.SmallInteger, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.UniqueConstraint("tenant_id", name="fee_settings_one_per_school"),
        sa.CheckConstraint("discount_limit_pct BETWEEN 0 AND 100", name="fee_settings_limit"),
    )
    tenant_table("fee_settings", "SELECT", "INSERT", "UPDATE")

    op.create_table(
        "student_fee_adjustments",
        tenant_id_column(),
        _id(),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("fee_head_id", sa.Uuid, nullable=False),
        sa.Column("type", sa.Text, nullable=False),
        sa.Column("value", sa.BigInteger, nullable=True),  # percent 1-100 | paisa | NULL
        sa.Column("first_period", sa.Text, nullable=False),
        sa.Column("last_period", sa.Text, nullable=False),
        sa.Column("reason", sa.Text, nullable=False),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("requested_by", sa.Uuid, nullable=False),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("decided_by", sa.Uuid, nullable=True),  # NULL when within the limit
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decision_reason", sa.Text, nullable=True),
        sa.Column("ended_by", sa.Uuid, nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("end_reason", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("student_id", "students"),
        _fk("fee_head_id", "fee_heads"),
        _fk("requested_by", "users"),
        _fk("decided_by", "users"),
        _fk("ended_by", "users"),
        sa.CheckConstraint(
            "CASE type WHEN 'percent' THEN coalesce(value BETWEEN 1 AND 100, false)"
            " WHEN 'fixed' THEN coalesce(value BETWEEN 1 AND 100000000000, false)"
            " WHEN 'waiver' THEN value IS NULL ELSE false END",
            name="fee_adjustments_value",
        ),
        sa.CheckConstraint(
            "first_period ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$'"
            " AND last_period ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$'"
            " AND first_period <= last_period",
            name="fee_adjustments_periods",
        ),
        sa.CheckConstraint(
            "length(btrim(reason)) BETWEEN 1 AND 500", name="fee_adjustments_reason"
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'ended')",
            name="fee_adjustments_status",
        ),
        sa.CheckConstraint(
            "(decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500)"
            " AND (decided_by IS NULL OR decided_by <> requested_by)",
            name="fee_adjustments_decision",
        ),
        sa.CheckConstraint(
            "num_nonnulls(ended_by, ended_at, end_reason) ="
            " CASE WHEN status = 'ended' THEN 3 ELSE 0 END"
            " AND (end_reason IS NULL OR length(btrim(end_reason)) BETWEEN 1 AND 500)",
            name="fee_adjustments_end",
        ),
    )
    op.create_index(
        "fee_adjustments_student",
        "student_fee_adjustments",
        ["tenant_id", "student_id", "fee_head_id"],
    )
    tenant_table("student_fee_adjustments", "SELECT", "INSERT")
    op.execute(f"GRANT UPDATE ({_DECISION_COLUMNS}) ON student_fee_adjustments TO fss_app")

    op.add_column("fee_challan_items", sa.Column("adjustment_id", sa.Uuid, nullable=True))
    op.create_foreign_key(
        "fee_items_adjustment_fkey",
        "fee_challan_items",
        "student_fee_adjustments",
        ["tenant_id", "adjustment_id"],
        ["tenant_id", "id"],
    )
    # a head has one charge line and at most one discount line
    op.drop_constraint("fee_items_head_key", "fee_challan_items")
    op.execute(
        "CREATE UNIQUE INDEX fee_items_head_key ON fee_challan_items"
        " (tenant_id, challan_id, fee_head_id, (adjustment_id IS NULL))"
    )
    op.drop_constraint("fee_items_amount", "fee_challan_items")
    op.create_check_constraint(
        "fee_items_amount",
        "fee_challan_items",
        "CASE WHEN adjustment_id IS NULL THEN amount_minor > 0 ELSE amount_minor < 0 END",
    )
    op.drop_constraint("fee_challans_total", "fee_challans")
    op.create_check_constraint("fee_challans_total", "fee_challans", "total_minor >= 0")

    op.create_table(
        "fee_challan_previous",
        tenant_id_column(),
        _id(),
        sa.Column("challan_id", sa.Uuid, nullable=False),
        sa.Column("source_challan_id", sa.Uuid, nullable=False),
        sa.Column("balance_minor", sa.BigInteger, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        _fk("challan_id", "fee_challans"),
        _fk("source_challan_id", "fee_challans"),
        sa.UniqueConstraint(
            "tenant_id", "challan_id", "source_challan_id", name="fee_previous_key"
        ),
        sa.CheckConstraint("balance_minor > 0", name="fee_previous_amount"),
    )
    tenant_table("fee_challan_previous", "SELECT", "INSERT")

    _functions()
    _permissions()


def _trigger_function(name: str, body: str) -> None:
    op.execute(
        f"CREATE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql"
        f" SET search_path = pg_catalog AS $$ {body} $$"
    )


def _functions() -> None:
    # One definition of "within the limit", used when a discount is asked for, when a challan
    # is issued and in the list. RLS keeps it inside the current school.
    op.execute(
        """
        CREATE FUNCTION fee_discount_within_limit(
          p_student uuid, p_head uuid, p_type text, p_value bigint
        ) RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
          SELECT CASE p_type
            WHEN 'percent' THEN p_value <= l.pct
            WHEN 'waiver' THEN 100 <= l.pct
            ELSE coalesce(p_value * 100 <= l.pct * (
              SELECT f.amount_minor
              FROM public.academic_sessions s
              JOIN public.enrollments e ON e.tenant_id = s.tenant_id AND e.session_id = s.id
                AND e.student_id = p_student AND e.status = 'enrolled'
              JOIN public.sections sec ON sec.tenant_id = e.tenant_id AND sec.id = e.section_id
              JOIN public.fee_structures f ON f.tenant_id = sec.tenant_id
                AND f.session_id = s.id AND f.class_id = sec.class_id AND f.fee_head_id = p_head
              WHERE s.is_current), false)
          END
          FROM (SELECT coalesce(
            (SELECT discount_limit_pct FROM public.fee_settings), 0)::bigint AS pct) l
        $$
        """
    )
    op.execute(
        "GRANT EXECUTE ON FUNCTION fee_discount_within_limit(uuid, uuid, text, bigint) TO fss_app"
    )

    _trigger_function(
        "fee_adjustment_guard",
        """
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
            IF NEW.status = 'approved' AND NOT public.fee_discount_within_limit(
              NEW.student_id, NEW.fee_head_id, NEW.type, NEW.value
            ) THEN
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
        """,
    )
    op.execute(
        "CREATE TRIGGER fee_adjustment_guard BEFORE INSERT OR UPDATE ON student_fee_adjustments"
        " FOR EACH ROW EXECUTE FUNCTION fee_adjustment_guard()"
    )

    # created_at = now() means "inserted by this transaction": nothing is added to an issued
    # challan later.
    _trigger_function(
        "fee_discount_line_guard",
        """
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
             OR NEW.amount_minor IS DISTINCT FROM -(CASE adj.type
                  WHEN 'percent' THEN charge * adj.value / 100
                  WHEN 'fixed' THEN least(adj.value, charge)
                  ELSE charge END)
          THEN
            RAISE EXCEPTION 'fee_discount: the line does not match an approved discount'
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NEW;
        END
        """,
    )
    op.execute(
        "CREATE TRIGGER fee_discount_line_guard BEFORE INSERT ON fee_challan_items"
        " FOR EACH ROW WHEN (NEW.adjustment_id IS NOT NULL)"
        " EXECUTE FUNCTION fee_discount_line_guard()"
    )

    _trigger_function(
        "fee_previous_guard",
        """
        DECLARE
          challan record;
          source record;
          paid numeric;
        BEGIN
          IF current_setting('transaction_isolation') <> 'read committed' THEN
            RAISE EXCEPTION 'fee_ledger: previous balances need read committed isolation'
              USING ERRCODE = 'check_violation';
          END IF;
          SELECT student_id, period, created_at INTO challan FROM public.fee_challans
            WHERE tenant_id = NEW.tenant_id AND id = NEW.challan_id;
          SELECT student_id, period, total_minor, voided_at INTO source FROM public.fee_challans
            WHERE tenant_id = NEW.tenant_id AND id = NEW.source_challan_id;
          SELECT coalesce(sum(amount_minor), 0) INTO paid FROM public.payment_allocations
            WHERE tenant_id = NEW.tenant_id AND challan_id = NEW.source_challan_id;
          IF challan.created_at IS DISTINCT FROM now()
             OR source.student_id IS DISTINCT FROM challan.student_id
             OR source.voided_at IS NOT NULL
             OR source.period >= challan.period
             OR NEW.balance_minor <> source.total_minor - paid
          THEN
            RAISE EXCEPTION 'fee_ledger: not the balance of an earlier unpaid challan'
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NEW;
        END
        """,
    )
    op.execute(
        "CREATE TRIGGER fee_previous_guard BEFORE INSERT ON fee_challan_previous"
        " FOR EACH ROW EXECUTE FUNCTION fee_previous_guard()"
    )


def _permissions() -> None:
    op.drop_constraint("role_permissions_format", "role_permissions")
    op.create_check_constraint(
        "role_permissions_format",
        "role_permissions",
        "permission_key ~ '^[a-z]+\\.(view|manage|reverse|waive|approve)$'",
    )
    # Existing schools, system roles only: admin gets both; principal both and accountant
    # fees.waive if they still manage fees. FORCE RLS binds the owner: set each school.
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
                " SELECT r.id, k.key FROM roles r"
                " CROSS JOIN (VALUES ('fees.waive'), ('fees.approve')) AS k(key)"
                " WHERE r.is_system AND (r.key = 'admin'"
                "   OR ((r.key = 'principal' OR (r.key = 'accountant' AND k.key = 'fees.waive'))"
                "     AND EXISTS (SELECT 1 FROM role_permissions p"
                "       WHERE p.role_id = r.id AND p.permission_key = 'fees.manage')))"
                " ON CONFLICT DO NOTHING"
            )
        )


def downgrade() -> None:
    # Refuses (check constraints) once discounted or zero-total challans exist: they are
    # ledger rows and are never dropped.
    op.drop_constraint("fee_challans_total", "fee_challans")
    op.create_check_constraint("fee_challans_total", "fee_challans", "total_minor > 0")
    op.drop_constraint("fee_items_amount", "fee_challan_items")
    op.create_check_constraint("fee_items_amount", "fee_challan_items", "amount_minor > 0")
    op.execute("DROP TRIGGER fee_discount_line_guard ON fee_challan_items")
    op.execute("DROP INDEX fee_items_head_key")
    op.create_unique_constraint(
        "fee_items_head_key", "fee_challan_items", ["tenant_id", "challan_id", "fee_head_id"]
    )
    op.drop_column("fee_challan_items", "adjustment_id")  # takes its foreign key
    for table in ("fee_challan_previous", "student_fee_adjustments", "fee_settings"):
        op.drop_table(table)
    for name in ("fee_adjustment_guard", "fee_discount_line_guard", "fee_previous_guard"):
        op.execute(f"DROP FUNCTION {name}()")
    op.execute("DROP FUNCTION fee_discount_within_limit(uuid, uuid, text, bigint)")
    # The wider permission format and the granted keys stay: backward compatible.
