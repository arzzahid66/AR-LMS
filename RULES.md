# RULES: locked decisions

These rules were decided by the project owner on 2026-12-22. **They do not change** unless the owner explicitly says so in a conversation, and the change is then recorded here with a date.
Every person and every AI agent working on this repo must follow them. If a task conflicts with a rule, stop and ask; do not work around it.

---

## R0. The core idea (never changes)
**FSS LMS is a multi-tenant, white-label platform where everything is configurable and controlled by us (the platform owner) from a Super Admin console.**
- **Multi-tenant**: many schools on one platform, each school's data fully isolated (R1).
- **White-label**: each school sees its own brand, name, logo, colours and domain, never ours (R5.4).
- **Everything editable / add-on based**: any feature can be added at any time, and any school can get **more or fewer services** than another. We decide per school what is switched on, without code changes and without breaking anything (R5).
- **We are in control**: a Super Admin console lets us see and manage all schools and roll features out gradually (R9).

---

## R1. Multi-tenant isolation
1. All schools share **one PostgreSQL database** (pooled). A **dedicated DB** per school is a premium option added **later**; same schema, same code, only the connection changes.
2. Every school-data table has `tenant_id uuid NOT NULL`, **Row-Level Security** enabled + forced, and a policy `tenant_id = current_setting('app.tenant_id')`.
3. Every request sets `SET LOCAL app.tenant_id` and `SET LOCAL app.user_id` inside its transaction. No tenant set → zero rows.
4. The app connects as a role that is **not** owner, **not** superuser, without `BYPASSRLS`.
5. Primary and foreign keys are **composite** `(tenant_id, id)`, so a row can never point into another school.
6. **Names are never identifiers.** Uniqueness, search and duplicate checks are always scoped to one school (`unique(tenant_id, admission_no)`); records across schools are never matched or merged.
7. CI must include a cross-tenant leak test; a new tenant table without RLS fails CI.

## R2. Identity and access
1. Each school has its **own portal (subdomain/domain) and its own logins**. A parent with children in two schools has two accounts.
2. Roles are **customisable per school** with module-level permissions; defaults seeded: admin, principal, accountant, teacher, parent, student.
3. Roles can be **scoped to branches** (`user_roles.branch_id`, NULL = all). The school admin/principal assigns branch scope. Hierarchy: Super Admin (platform) → School Admin/Principal → branch-scoped staff.
4. Passwords: **argon2 hash only**. Never store or show retrievable passwords. Reset by link/OTP.

## R3. Audit: every change has an owner
1. Every table has `created_by, created_at, updated_by, updated_at`, filled by **DB triggers** from `app.user_id`, not by app code. Writes without `app.user_id` are rejected.
2. Important tables (fees, payments, attendance, students, roles) write `audit_log` with before/after values, actor, role, time, IP, reason.
3. `audit_log` is **append-only**: app role has INSERT only. Nobody, including school admins, can erase history.

## R4. Money and fees
1. Currency **PKR**. Amounts stored as whole **paisa** in `bigint` (`amount_minor`, Rs 1 = 100). UI shows rupees. `tenants.currency` exists (default 'PKR').
2. Challans, payments and allocations are **never edited or deleted** after issue. Mistakes are fixed by **reversing entries**.
3. A challan's balance is always computed from allocations. **No "mark as paid" shortcut.**
4. Discounts/waivers/write-offs need the `fees.waive` permission + a mandatory reason; above the school's limit they need principal approval.
5. Arrears carry forward automatically as "previous balance" lines linked to the original challans.
6. A nightly integrity check verifies every challan balance and alerts on mismatch.
7. Staff with `fees.manage` in a branch see the full guardian phone in that branch's defaulters list, because they make the reminder calls (owner decision 2026-12-24). Elsewhere the student-record masking rule stays.

## R5. Modular, feature-flagged, white-label
1. Every feature is a **self-contained module** (own router, models, migrations, permissions, menu entries) registered in a module registry. Modules depend only on **core** (tenants, users, roles, branches, sessions, classes, students), never on each other's internals; they communicate via core services/events.
2. Every module can be **enabled/disabled per school** (`tenant_modules`). Disabled = API rejects, UI hides, data kept. Plans are bundles of modules.
3. Migrations are **additive** (expand → migrate → contract). No destructive change in one step.
4. **White-label**: each school's name, logo, colours, domain, PWA manifest, notifications and PDFs carry the school's brand. Our brand appears only as an optional "Powered by".
5. **School branding & website settings** (owner decision 2026-12-22): each school's admin manages its own **name, logo, colours and HD images** (hero/slider, campus gallery) from **Settings**, with no developer needed. The same settings feed the app, PDFs and the **school website we build and host for them**. Images go to object storage, and we serve resized, compressed versions for speed on phones.
6. **Per-school colour scheme & theme** (owner decision 2026-12-22): each school picks its **own colour scheme** (primary, secondary/accent, plus light/dark mode where offered) from Settings, either from ready-made presets or custom colours. It can be changed any time and applies everywhere (app, PWA theme colour, PDFs, school website) **without code changes or redeploy**. Build all UI on theme tokens (CSS variables), never hard-coded colours. The system checks text contrast and warns if a chosen colour is hard to read; a "reset to default" option is always available.

## R6. Stack (fixed)
- Backend: Python 3.12, FastAPI, SQLAlchemy 2, Alembic, Pydantic v2
- Frontend: Next.js + TypeScript, **PWA** (installable from the browser, no app store)
- Database: PostgreSQL 16+; PgBouncer (transaction mode); Redis for jobs
- **Monorepo**: `apps/api`, `apps/web`, `packages/api-client`, `infra`, `docs`. Only **two app folders**: the PWA (admin, teacher, parent, super admin) is part of `apps/web`, not a separate app. A native store app (`apps/mobile`) is added later only if needed.
- Hosting: own VPS (e.g. Hetzner) running API, web and DB; files in S3-compatible object storage, never in the DB
- **Environments** (owner decision 2026-12-22):
  - **Local**: Docker (Docker Compose) for Postgres, Redis and services, for development and testing only
  - **Testing/staging**: Vercel (web + FastAPI) with a **Neon free-tier** Postgres. This is temporary, not production. `vercel.json` and a small entry file are optional adapters; code is never shaped around Vercel. Background jobs, push schedules and nightly checks are tested on the server, not on Vercel.
  - **Production**: our own server with **PostgreSQL installed on the server** (same schema/migrations), plus API, web, Redis and Caddy. Neon is not used in production long-term.
- **AI/LLM**: OpenAI API (Phase 3 features), called only from the backend; key stored server-side; per-school usage limits and cost tracking.
- WhatsApp: each school connects **its own** Meta WhatsApp API; not our cost

## R7. Attendance
1. All methods are offered (teacher in class via app, office manual, QR/ID card, face, biometric, optional period-wise); **each school chooses** which to enable.
2. One record per student per day; repeat scans update check-in/out.
3. When a teacher saves attendance, **every parent is notified**: present ("reached school, attendance marked"), late, or absent. Alerts wait for an undo window (default 5 min); corrections send an update. "Absent" alerts cannot be muted by parents.
4. Students are never auto-marked absent silently; teachers confirm unmarked students.
5. An attendance record keeps the section it was marked in. After a section change, old attendance stays with the old section (owner decision 2026-12-24).

## R9. Super Admin console (platform owner) (decided 2026-12-22)
A separate platform area (`apps/web/app/(platform)`, platform API with its own role; never reachable from a school's portal) where **we** manage the whole business:
1. **All schools in one place**: list, search, status (trial / active / suspended), branches, student/staff counts, last activity, storage and usage, plan, billing status.
2. **Create and onboard a school**: name, subdomain/domain, branding, first admin account, plan.
3. **Per-school services (add-ons)**: switch any module on/off for any school and set its limits (e.g. students cap, AI usage, WhatsApp). One school can get extra services, another fewer.
4. **Staged feature rollout**: every new feature ships behind a flag that is **off for everyone**. We enable it for **one pilot school first**, test, then enable it for selected schools or **all schools** with one action. We can switch it off again instantly if something breaks. Rollout states: `off → pilot (chosen schools) → general (all) → retired`.
5. **Plans**: define plans (Basic / Standard / Premium) as bundles of modules + limits; per-school overrides on top.
6. **Suspend / reactivate** a school (e.g. unpaid): login blocked, data kept.
7. **Platform billing**: our invoices to schools, payment status, reminders.
8. **Support tools**: view a school's settings and audit log; "impersonate" a school admin only with a logged reason, and that is visible in the school's audit log.
9. **Announcements to schools** (maintenance, new feature).
10. Super Admin accounts need **2FA**; every platform action goes to the platform audit log.

Data: control DB tables `tenants`, `tenant_domains`, `tenant_branding`, `plans`, `subscriptions`, `tenant_modules (tenant_id, module_key, enabled, limits jsonb, enabled_by, enabled_at)`, `feature_flags (key, stage, description)`, `feature_flag_tenants (flag_key, tenant_id)`, `platform_invoices`, `super_admins`, `platform_audit_log`.

## R8. Data safety
1. Daily full backup + continuous WAL archiving (point-in-time restore), copied off-server; restore tested every quarter.
2. School secrets (WhatsApp/JazzCash keys) are stored encrypted; never returned to the browser.
3. Don't copy the reference portal's UI, branding or code: features only.

## R10. Way of working (decided 2026-12-22)
1. Save tokens: agents read only what the task needs; handoff sections stay short; subagents run on Sonnet, security review on the main model.
2. Pipeline lite for small changes, as in AGENTS.md. Security review is never skipped for auth, permissions, tenancy, money, uploads or new tables/endpoints.
3. Testing with the fewest tokens (owner decision 2026-12-23): Playwright spec files run from the CLI, reading only the pass/fail summary; Playwright MCP only for visual checks a spec can't cover, few screenshots; no Chrome extension. Changes only when the owner explicitly says so.
4. Faster slices (owner decision 2026-12-23): fss-backend runs the API suite + lint; fss-frontend and fss-pwa-mobile run only the e2e specs for the screens they changed, batching fixes into one run; fss-qa alone runs the full suite (`make test`, `make e2e`, API-mode e2e) once at the end.
5. Latest documentation first (owner decision 2026-12-24): AI features (LLM calls, agents, chatbots, quiz generator) are built with **LangChain**, following its current documentation (LangChain docs MCP server when connected, otherwise the official docs site). For all other code (Python, FastAPI, Next.js, any library), use the current stable version when adding a dependency and check the documentation of the installed version before using its API; never rely on a model's memory for versions or APIs.

## R11. Owner decisions of 2026-12-25 (lead's suggestions accepted)
1. **Students cap** (plan limit): warn the school and show it in the Super Admin console; never block an admission or import.
2. **Discount reasons** are visible only to people with `fees.waive` or `fees.approve`; others see the amount only.
3. A **reversal** counts in the daily collection under the person who entered it.
4. **Family slip** lists siblings who left with dues, marked "left".
5. **Staff attendance** stays part of the `attendance` service. Night shifts across midnight are not supported until a school needs them.
6. **Staff report** gets an "only absent/late" filter and a table on desktop.
7. Finished phases are pushed to GitHub by the owner; the lead hands over the command.
8. **`develop`** holds all finished code together: after testing passes, the lead merges each slice into it by pull request. `main` is merged only by the owner.
