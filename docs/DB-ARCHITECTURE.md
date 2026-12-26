# FSS LMS: Multi-Tenant Database Architecture

Status: draft v1 (2026-12-22). Covers the tenancy model + the Phase-1 schema.
Stack: PostgreSQL 16+, FastAPI (SQLAlchemy 2 + Alembic), Next.js PWA.

---

## 1. Tenancy model: hybrid "pool by default, silo on demand"

| Tier | Where the school's data lives | Who gets it |
|---|---|---|
| **Pooled** (default) | One shared Postgres DB; every row carries `tenant_id`; isolation enforced by **Row-Level Security** | All schools on the standard plan |
| **Dedicated** (premium) | Its own Postgres database (same server or its own), **identical schema**, RLS still on | Schools that pay for separate data |

Why this model:
- One schema and one codebase. A dedicated DB is just a different connection string, not a code fork.
- RLS means a forgotten `WHERE tenant_id = …` in FastAPI **cannot** leak another school's data. The database refuses it.
- 100 schools × ~1,500 students fits comfortably in a single Postgres (see §8).
- Moving a school from pooled to dedicated = `pg_dump` filtered by `tenant_id` → restore → flip `tenants.db_route`.

```
                 ┌───────────────────────────── control DB (platform) ─┐
 school-a.app →  │ tenants, domains, plans, subscriptions,             │
 school-b.app →  │ super_admins, tenant routing (pooled | dsn)         │
                 └───────────────┬─────────────────────────────────────┘
                                 │ resolve tenant from subdomain/host
              ┌──────────────────┴───────────────────┐
              ▼                                      ▼
   shared "pool" DB (RLS on)              dedicated DB per premium school
   tenant_id on every row                 same schema, RLS still on
```

## 2. Request flow (FastAPI)

1. **Resolve tenant** from the host (`school-a.fsslms.pk` or a custom domain) via the control DB, cached in memory/Redis.
2. Pick the connection pool: `pool` or the tenant's dedicated DSN.
3. Open a transaction and set the tenant context:
   ```sql
   SET LOCAL app.tenant_id = '<uuid>';
   SET LOCAL app.user_id   = '<uuid>';   -- for audit triggers
   ```
   `SET LOCAL` resets at transaction end, so pooled connections never carry over a tenant (safe with PgBouncer in transaction mode).
4. The JWT also carries `tenant_id`; the middleware rejects a token whose tenant ≠ resolved host tenant.

### DB roles
| Role | Purpose | RLS |
|---|---|---|
| `fss_owner` | Owns tables, runs Alembic migrations | n/a (owner) |
| `fss_app` | FastAPI runtime. **Not** owner, **not** superuser, no `BYPASSRLS` | Enforced |
| `fss_platform` | Super-admin console / cross-tenant reports | `BYPASSRLS`, separate service only |

## 3. RLS pattern (applied to every tenant table)

```sql
ALTER TABLE students ENABLE ROW LEVEL SECURITY;
ALTER TABLE students FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON students
  USING      (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
```
- If `app.tenant_id` is not set, `current_setting(..., true)` returns NULL → **zero rows** (fail closed).
- `tenant_id` defaults from the context so the app can't forget it:
  `tenant_id uuid NOT NULL DEFAULT current_setting('app.tenant_id')::uuid`
- A CI test loops over all tables and fails if any table with `tenant_id` lacks RLS + policy.

### Cross-tenant reference protection
Foreign keys are **composite** `(tenant_id, id)`, so a row can never point to another school's row even via a bug:
```sql
CREATE TABLE sections (
  tenant_id uuid NOT NULL,
  id        uuid NOT NULL DEFAULT uuidv7(),
  class_id  uuid NOT NULL,
  ...
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, class_id) REFERENCES classes (tenant_id, id)
);
```
Bonus: every PK/FK index starts with `tenant_id`, which is exactly what RLS filters on.

## 4. Conventions
- **IDs:** UUIDv7 (time-ordered, index-friendly, safe to expose). Human codes (`STU-000123`, challan no.) are separate columns, unique per tenant.
- **Money:** `bigint` in paisa (`amount_minor`), plus `currency char(3)` on the tenant. No floats.
- **Time:** `timestamptz` in UTC; tenant has a `timezone` (default `Asia/Karachi`); attendance uses `date`.
- **Soft delete:** `status` / `archived_at` on master data (students, staff). Never hard-delete financial rows: reverse them.
- **Audit columns:** `created_at, created_by, updated_at, updated_by` on all tables + a generic `audit_log`.
- **Branches:** tables that belong to a campus carry `branch_id`; role grants can be scoped to a branch.
- **Files** (photos, diary attachments, receipts): object storage, key = `tenant/<tenant_id>/...`. DB stores the key only.
- **Passwords:** argon2 hash only. No reversible storage, ever.

## 5. Control DB (platform schema): not tenant-scoped

| Table | Key columns |
|---|---|
| `tenants` | id, slug, name, status (trial/active/suspended), timezone, currency, `db_route` ('pool' or dedicated DSN ref), created_at |
| `tenant_domains` | tenant_id, host (subdomain or custom domain), is_primary |
| `plans` | id, name, price_model (flat / per_student), price_minor, limits jsonb |
| `subscriptions` | tenant_id, plan_id, starts_on, ends_on, status, student_cap |
| `platform_invoices` | tenant_id, period, amount_minor, status: **our** billing to schools |
| `super_admins` | id, email, password_hash, mfa_secret |
| `tenant_secrets` | tenant_id, kind (whatsapp_meta, jazzcash, easypaisa), ciphertext (encrypted with app KMS key) |

## 6. Tenant schema: Phase 1

```mermaid
erDiagram
  BRANCHES ||--o{ CLASSES : has
  ACADEMIC_SESSIONS ||--o{ ENROLLMENTS : scopes
  CLASSES ||--o{ SECTIONS : has
  SECTIONS ||--o{ ENROLLMENTS : contains
  STUDENTS ||--o{ ENROLLMENTS : "enrolled per session"
  FAMILIES ||--o{ STUDENTS : groups
  FAMILIES ||--o{ GUARDIANS : groups
  STUDENTS ||--o{ STUDENT_GUARDIANS : ""
  GUARDIANS ||--o{ STUDENT_GUARDIANS : ""
  USERS ||--o| STAFF : "login for"
  USERS ||--o| GUARDIANS : "login for"
  USERS ||--o| STUDENTS : "login for"
  USERS ||--o{ USER_ROLES : ""
  ROLES ||--o{ USER_ROLES : ""
  ROLES ||--o{ ROLE_PERMISSIONS : ""
  SUBJECTS ||--o{ TEACHING_ASSIGNMENTS : ""
  SECTIONS ||--o{ TEACHING_ASSIGNMENTS : ""
  STAFF ||--o{ TEACHING_ASSIGNMENTS : teaches
  ENROLLMENTS ||--o{ STUDENT_ATTENDANCE : ""
  STAFF ||--o{ STAFF_ATTENDANCE : ""
  FEE_HEADS ||--o{ FEE_STRUCTURES : "amount per class"
  FEE_CHALLANS ||--o{ FEE_CHALLAN_ITEMS : lines
  STUDENTS ||--o{ FEE_CHALLAN_ITEMS : "billed for"
  FAMILIES ||--o{ FEE_CHALLANS : "family voucher"
  FEE_CHALLANS ||--o{ PAYMENT_ALLOCATIONS : ""
  PAYMENTS ||--o{ PAYMENT_ALLOCATIONS : ""
```

All tables below also have `tenant_id` (PK prefix) + audit columns.

### 6.1 Organisation & access
| Table | Columns (main) | Notes |
|---|---|---|
| `branches` | id, name, address, is_main | "Main Campus" auto-created |
| `academic_sessions` | id, name ("2026-27"), starts_on, ends_on, is_current | one current per tenant (partial unique index) |
| `users` | id, username, email, phone, password_hash, status, last_login_at, must_change_password | unique (tenant_id, username) |
| `roles` | id, key, name, is_system | system: admin, principal, accountant, teacher, parent, student |
| `permissions` | key (e.g. `fees.collect`) | global catalogue, seeded |
| `role_permissions` | role_id, permission_key | |
| `user_roles` | user_id, role_id, branch_id NULL | NULL = all branches |
| `password_reset_requests` | user_id, token_hash, expires_at, used_at | replaces "saved passwords" |

### 6.2 Academics structure
| Table | Columns | Notes |
|---|---|---|
| `classes` | id, branch_id, name ("Grade 5"), level_order | |
| `sections` | id, class_id, name ("A"), class_teacher_id, capacity | |
| `subjects` | id, name, code | |
| `class_subjects` | class_id, subject_id | |
| `teaching_assignments` | section_id, subject_id, staff_id, session_id | "Assign Teachers" |

### 6.3 People
| Table | Columns | Notes |
|---|---|---|
| `families` | id, family_no, primary_phone, address | sibling grouping, family vouchers |
| `guardians` | id, family_id, user_id, first/last name, phone, cnic, email, relation | |
| `students` | id, admission_no, family_id, user_id, first/last name, dob, gender, form_b_no, blood_group, religion, nationality, photo_key, status (active/inactive/alumni), admitted_on, medical_notes, emergency_name/phone | `unique(tenant_id, admission_no)` |
| `student_guardians` | student_id, guardian_id, is_primary | |
| `enrollments` | id, student_id, session_id, section_id, roll_no, status (enrolled/promoted/left) | **one row per student per session**: promotion = new row, history kept |
| `staff` | id, user_id, branch_id, employee_no, name, designation, cnic, phone, joined_on, status, shift_start, shift_end, salary_type | |
| `duplicate_candidates` | entity (student/guardian), a_id, b_id, score, status | import de-dupe queue |
| `student_imports` | id, branch_id, session_id, status, file_sha256, row_count, rows (jsonb, cleared when finished or after 7 days), decisions, summary | CSV import staging; not copied to audit_log (migration 0017) |

### 6.4 Attendance
| Table | Columns | Notes |
|---|---|---|
| `student_attendance` | enrollment_id, section_id, date, status (P/A/L/LV/HD), source (manual/qr/face/biometric), marked_by, marked_at | `unique(tenant_id, enrollment_id, date)`; `section_id` is the section the mark was made in and is never rewritten (RULES R7.5) |
| `staff_attendance` | staff_id, branch_id, date, status (P/A/L/LV/HD), check_in, check_out, shift_start, shift_end, late_minutes, note, source (manual), version, marked_by, marked_at, self_marked | `unique(tenant_id, staff_id, date)`; `branch_id` and the shift are the ones at marking time and are never rewritten; times are the school's wall clock; `version` detects concurrent saves |
| `student_leave_requests` (built, 0023) | student_id, from_date, to_date (max 30 days), reason, status (pending/approved/rejected/withdrawn), note (rejection only), version | no overlapping pending/approved requests per child (exclusion constraint, `btree_gist` in schema `extensions`); never deleted. Staff leave: own table, later |
| `holidays` / `calendar_events` | date range, type (holiday/exam/meeting/event/sports/other), title | dashboard calendar |

### 6.5 Fees (Phase 1 core)
| Table | Columns | Notes |
|---|---|---|
| `fee_heads` | id, name, kind (primary/additional), frequency (monthly/quarterly/annual/one_time), is_active | |
| `fee_structures` | session_id, class_id, fee_head_id, amount_minor | amount per class |
| `fee_settings` | discount_limit_pct (0-100) | one row per school; no row = 0, so every discount needs approval |
| `student_fee_adjustments` | student_id, fee_head_id, type (percent/fixed/waiver), value, first_period, last_period, reason, status (pending/approved/rejected/ended), requested/decided/ended by+at+reason | terms never edited: end and add a new row; no overlap per student+head+month; maker ≠ checker |
| `fee_challans` | id, challan_no, family_id NULL, period (yyyy-mm), issue_date, due_date, total_minor, paid_minor, status (draft/issued/partial/paid/overdue/void) | one challan can cover a whole family |
| `fee_challan_items` | challan_id, student_id, fee_head_id, description, amount_minor, adjustment_id NULL | lines per student per head; a discount is a separate negative line |
| `fee_challan_previous` | challan_id, source_challan_id, balance_minor | "previous balance" snapshot at issue; not part of total_minor |
| `payments` | id, receipt_no, payer_guardian_id, method (cash/bank/jazzcash/easypaisa/card), amount_minor, received_at, received_by, reference, proof_key, status (pending_verification/confirmed/reversed) | |
| `payment_allocations` | payment_id, challan_id, amount_minor | supports partial + multi-challan payments |
| `late_fee_rules` | after_days, amount_minor or pct | |
| `fee_integrity_runs` | started_at, finished_at, status (ok/mismatch/failed), challans_checked, payments_checked, mismatch_count | one row per school and nightly run; append-only, times stamped by the database |
| `fee_integrity_findings` | run_id, kind, challan_id NULL, payment_id NULL, expected, found | at most 1,000 stored per run; append-only |

**Rule:** challan `paid_minor` / `status` are derived from allocations (trigger or service). A correction = a reversing payment, never an UPDATE of history.

**Built so far (migrations 0010, 0013):** `paid_minor` and `status` are computed, not stored. `total_minor` may be 0 (fully discounted), never below. Percent discounts round down to a whole paisa. A fixed discount approved automatically is re-checked at issue; if it is now above the limit, that student's challan is not issued until the discount is ended and approved again. `family_id`, payer, proof and `late_fee_rules` are not built.

### 6.6 Communication & audit
| Table | Columns |
|---|---|
| `announcements` | title, body, audience (all/class/section/role), publish_at, created_by |
| `attendance_alerts` (built, 0022) | student_id, date, user_id, status, sent_status, state (pending/sent/failed/no_phone/skipped/expired), due_at, attempts, sent_at; one row per child, day and parent login; deleted after 90 days |
| `attendance_settings` (built, 0022) | undo_minutes (0-30, one row per school) |
| `notifications` (not built) | user_id, channel (push/whatsapp/sms/in_app), template, payload jsonb, status, sent_at |
| `push_subscriptions` (built, 0022) | user_id, token_version, endpoint, endpoint_hash, p256dh, auth (one row per phone; `users.mute_present_alerts` holds the mute) |
| `audit_log` | actor_user_id, action, entity, entity_id, before jsonb, after jsonb, at, ip (append-only, partitioned by month) |

Phase 2/3 tables (exams, results, diary, timetable, salaries, expenses, LMS, question bank, shop) follow the same conventions. Design them when we get there.

## 6.7 Audit trail & fee integrity (decided 2026-12-22)

**Every change records who made it.** No exceptions: principal, accountant, teacher, super admin.

1. Every table: `created_by`, `created_at`, `updated_by`, `updated_at`.
2. They are filled by a **database trigger** from `app.user_id` (set with `SET LOCAL` on each request, same as `app.tenant_id`), not by app code, so no endpoint can forget them. A write with no `app.user_id` is rejected.
3. A generic trigger writes `audit_log` on INSERT/UPDATE/DELETE of important tables (fees, payments, attendance, students, roles): actor user id, role, action, table, row id, **before and after values (jsonb)**, time, IP, reason.
4. `audit_log` is **append-only**: the app role has INSERT only (no UPDATE/DELETE/TRUNCATE). Not even a school admin can erase history. Admins see a "History" tab on every student, challan and payment.

**Fees can never silently change:**
- Challans, payments and allocations are never edited or deleted after issue. A mistake is fixed by a **reversing entry**; both stay visible.
- A challan's balance is always computed from its allocations. There is no "mark as paid" button that skips a payment record.
- Discounts, waivers and write-offs need the `fees.waive` permission + a mandatory **reason**; above a limit set by the school they need **principal approval** (maker–checker).
- Nightly integrity check: for every challan, `total − allocations = balance`; any mismatch alerts the admin and us. Built (migrations 0015, 0016): the `worker` process (Arq) runs it at 02:00 Asia/Karachi. It proves the ledger adds up, not that nobody altered it; `audit_log` is the evidence for that.
- Arrears (2–3 months pending) carry forward on the next challan as "previous balance" lines linked to the original unpaid challans. They are never re-typed by hand.
- Backups: daily full + continuous WAL archiving (point-in-time restore to any minute), copied off-server, restore tested quarterly.

## 7. Key indexes
```sql
-- most queries are "this tenant, this date, this section"
CREATE INDEX ON student_attendance (tenant_id, date, enrollment_id);
CREATE INDEX ON student_attendance (tenant_id, section_id, date);
CREATE INDEX ON fee_challans      (tenant_id, period, status);
CREATE INDEX ON fee_challans      (tenant_id, family_id);
CREATE INDEX ON enrollments       (tenant_id, session_id, section_id);
CREATE INDEX ON students          (tenant_id, status);
CREATE UNIQUE INDEX ON academic_sessions (tenant_id) WHERE is_current;
-- search by name/phone/admission no.
CREATE INDEX ON students USING gin ((first_name || ' ' || coalesce(last_name,'')) gin_trgm_ops);
```

## 8. Sizing (estimate)
| Data | Per school / year (1,500 students) | 100 schools / year |
|---|---|---|
| Student attendance | 1,500 × ~220 days ≈ 330k rows (~30 MB with indexes) | ~33M rows, ~3 GB |
| Challan items | 1,500 × 12 × ~3 heads ≈ 54k rows | ~5.4M rows |
| Everything else | small | < 1 GB |

→ A single 4–8 GB RAM VPS holds years of data. When `student_attendance` / `audit_log` grow, partition them by year/month. Photos and files go to object storage, not the DB.

## 9. Migrations, backups, ops
- **Alembic** is the single source of schema truth. A deploy runs migrations against the pool DB **and** every dedicated DB (loop over `tenants` where `db_route != 'pool'`).
- Every migration that adds a tenant table must add RLS + policy (enforced by the CI test in §3).
- **Backups:** nightly `pg_dump` (or pgBackRest + WAL for point-in-time restore) → off-server storage; restore drill quarterly.
- **Per-school export:** a script that dumps one tenant's rows (for offboarding or moving to a dedicated DB).
- **Connection pooling:** PgBouncer (transaction mode) in front of Postgres; tenant context via `SET LOCAL` only.

## 10. Decisions to confirm
1. ~~Login scope~~ **Decided (2026-12-22):** per-school logins on each school's own subdomain/portal. A parent with children in two schools has two separate accounts.
2. ~~Branch permissions~~ **Decided (2026-12-22): yes, in Phase 1.** The school admin/principal grants each user a role **per branch** (e.g. accountant for Branch 1 only) via `user_roles.branch_id`; NULL = all branches. APIs filter branch-owned data by the user's allowed branches.
   Hierarchy: Super Admin (us, platform) → School Admin / Principal (per school, all branches) → branch-scoped staff.
3. ~~Dedicated-DB tier~~ **Decided (2026-12-22): later.** Launch with all schools in the shared DB; the design already supports moving a school to its own DB when one asks/pays.
4. ~~Money~~ **Decided (2026-12-22):** Pakistan only, currency **PKR**. Amounts stored as whole numbers in paisa (`bigint amount_minor`, Rs 1 = 100), shown in rupees in the UI. `tenants.currency` stays (default 'PKR') so another country is possible later without a migration.
