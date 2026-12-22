# PROGRESS

Running log of what is done, in progress and next. **Newest entry on top.** Update at the end of every working session or finished task.

Format per entry: date · phase/milestone · what changed · decisions · next step.

---

## Current status
- **Phase:** 1, M1 (auth, roles, branches + Super Admin v1): in progress. 0B slices 1–4 done; testing deploy moved to after M1 (owner 2026-12-22)
- **Next step:** M1 slice 1 `m1-auth` (users, argon2, JWT login per school, first-login password change, reset link, auth by default)
- **Blocked on owner:** create `.env.example` at repo root (template in `docs/handoffs/0b-api-skeleton.md`; agents are not allowed to write `.env*` files)
- **Blocked on owner:** nothing for Phase 0A. Name/domain can come later. See [docs/KICKOFF-CHECKLIST.md](docs/KICKOFF-CHECKLIST.md) for later inputs.

## Phase checklist
- [x] Phase 0A: clickable UI prototype approved by owner (2026-12-22)
- [x] Phase 0B: backend foundation (tenant middleware, RLS, audit, leak test, CI); testing deploy after M1
- [ ] M1: Auth, roles, branches
- [ ] M2: Academics & people
- [ ] M3: Attendance + parent alerts
- [ ] M4: Fees
- [ ] M5: Dashboard + parent PWA v1
- [ ] M6: Production + pilot
- [ ] Phase 2
- [ ] Phase 3

---

## Log

### 2026-12-22: Start M1
- Owner: start next phase; testing deploy (Vercel + Neon) after M1
- Branch `feature/m1-auth`, stacked on `feature/phase-0b-foundation` (nothing pushed yet; push needs the owner)
- M1 slices planned: (1) `m1-auth` users + login + password change/reset + auth by default (T1) (2) `m1-roles` custom roles, permissions, branch-scoped user roles, branches + academic sessions (3) `m1-platform-api` platform role/DB access, super admins with TOTP 2FA, platform audit log, schools onboard/branding/plans/modules/flags/suspend (4) `m1-platform-ui` wire the Super Admin console (5) `m1-school-ui` login, users/roles/branches screens
- Defaults until the owner says otherwise: seeded roles per RULES R2.2; reset by email link (dev: link printed in the API log, no real email/SMS provider yet)

### 2026-12-22: Phase 0B slice 4, generated API client + web shell from API (`0b-api-client`)
- `make openapi` (deterministic, no DB) + stale check; `packages/api-client` (openapi-typescript + openapi-fetch) + `make gen-client` + CI check; `/tenant` lists only registered modules
- Web `getCurrentTenant` reads the school from the API server-side when `API_URL` is set (mocks otherwise); not-found / suspended / unavailable pages, never another school; X-Tenant only with `FSS_DEV_TENANT_HEADER=1` + `FSS_ENV=local`; logo limited to same-origin paths
- Pipeline: fss-backend → fss-frontend → fss-pwa-mobile PASS → fss-security PASS (C1, C3 fixed) → fss-qa **READY FOR OWNER** (api 64, web 49, e2e 89, API-mode e2e)
- Commit `861fc39`
- **Deploy prerequisites (before any non-local deploy):** T1 auth by default (M1); C2 school from the visited host only (no cookie/picker outside dev) + trusted host forwarding per the recommendation in `docs/handoffs/0b-api-client.md`; C4 close `/docs`, `/redoc`, `/openapi.json` outside local; S1/S2 pin CI actions by SHA + persist-credentials false; S4 narrower Makefile export

### 2026-12-22: Phase 0B slice 3, modules + feature flags (`0b-modules-flags`)
- Module registry with router-level `require_module` guard (generic 403, data kept); placeholder module endpoints for students/attendance/fees/announcements; `feature_flags` + `feature_flag_tenants` with `enabled_feature_flags()` (no cross-school pilot exposure); `/tenant` returns enabled flag keys
- Pipeline: fss-backend → fss-security PASS → fss-qa **READY FOR OWNER** (api 60 tests, web 43, e2e 89)
- Later: `/tenant` should list only module keys that exist in the code registry (QA Q1); platform audit log for module/flag changes (M1)

### 2026-12-22: Phase 0B slice 2, tenancy + RLS + audit (`0b-tenancy`)
- Control tables, sample tenant table `branches`, RLS enable+force with `tenant_isolation` (empty context → no rows), `resolve_tenant` SECURITY DEFINER host lookup, transaction-scoped tenant context, audit columns + append-only `audit_log` via SECURITY DEFINER trigger, `tenant_table()` migration helper, dev seed, `/api/v1/tenant` (public branding + enabled modules) and `/api/v1/branches`
- Leak/catalog tests guard every future table (RLS, no views, no extra policies, unique indexes start with tenant_id); static guard on `set_config`; DEV_MODE refuses to start outside `APP_ENV=local`
- Pipeline: fss-backend → fss-security PASS (T2–T6 fixed before QA, rechecked PASS) → fss-qa **READY FOR OWNER** (api 49 tests, web 43, e2e 89)
- **Must-do before any non-local deploy (T1):** auth by default on school-data endpoints (M1)
- Owner decision later: whether/how schools may read audit history (History tab); now `fss_app` has no access to `audit_log`
- ERD checked: no change needed at its level of detail

### 2026-12-22: Phase 0B slice 1, API skeleton (`0b-api-skeleton`)
- `apps/api` (FastAPI, Python 3.12 via uv, SQLAlchemy async, Alembic baseline), `/health` + `/health/db`; roles `fss_owner` (migrations) / `fss_app` (no superuser/BYPASSRLS, no default grants); Docker stack (Postgres 16 on host port 5433, PgBouncer transaction mode, Redis, API); Makefile; GitHub Actions CI
- Pipeline: fss-backend → fss-security PASS (6 low findings deferred: pin actions by SHA, persist-credentials false, SecretStr DB URL, narrower Makefile export, compose local-only comment, Redis password) → fss-qa **READY FOR OWNER** (api 5 tests, web 43, e2e 89)
- GNU make installed on the dev machine via winget (user scope)
- Open: `.env.example` (owner), `/health/db` timeout when Postgres is down behind PgBouncer (next slice)

### 2026-12-22: Owner approved Phase 0A; start Phase 0B
- Owner: "theek hai, done"; UI/design polish can happen later when screens are wired to the real API (M1–M5)
- 0A PR to `main` not opened yet (push needs owner go-ahead). `feature/phase-0b-foundation` is branched from `feature/phase-0a-prototype` (stacked), because it needs the monorepo root from 0A
- 0B slices planned: (1) `0b-api-skeleton` (2) `0b-tenancy` (control tables, RLS, DB roles, tenant middleware, audit triggers, leak test) (3) `0b-modules-flags` (module registry + flag guard) (4) `0b-api-client` (OpenAPI → `packages/api-client`, web reads tenant/branding from API) (5) `0b-deploy` (Vercel + Neon testing; needs owner accounts)

### 2026-12-22: Phase 0A slice 4, teacher attendance + parent home (`0a-teacher-parent`)
- Teacher: today's classes, mark attendance (default Present with confirm, P/A/L, sticky save bar, 5-min undo, correction mode); rules in `lib/attendance.ts`
- Parent: child switcher, today's attendance, dues, month calendar, read-only fees
- Per-role data allow-lists (`lib/views.ts`): teacher's browser gets no fee/family data; parent only own family
- Pipeline: fss-frontend → fss-pwa-mobile PASS (4 fixes: undo in sticky bar, selected-state contrast, calendar a11y) → fss-qa SEND BACK (fee tariff leaked to teacher payload) → fixed → **READY FOR OWNER** (unit 43/43, e2e 89/89, repeat 178/178)
- Handoff: `docs/handoffs/0a-teacher-parent.md`. Commit `1ccc7a5`
- Cleanup pending: `apps/web/components/area-home.tsx` is unused (agents cannot delete files in this setup)
- Known prototype limits: teacher's save doesn't reach the parent view (separate logins, client-only state); chosen child resets on reload

### 2026-12-22: Phase 0A slice 3, school admin (`0a-admin`)
- Dashboard (KPIs per module/role), students list/detail + 4-step registration (zod, per-school duplicate admission no.), fees: challans, generate, counter collection (partial, oldest first), reversal-only corrections; fee math in `lib/fees.ts`
- Pipeline: fss-frontend → fss-pwa-mobile (1 send-back: CNIC/Form-B dashes on iPhone keypad; 3 CSS/layout fixes) → fss-qa **READY FOR OWNER** (unit 31/31, e2e 70/70)
- Handoff: `docs/handoffs/0a-admin.md`. Commit `4073638`
- Open for owner: should accountants be able to register students? (currently yes)
- Later (non-blocking): focus management for screen readers, family picker for big schools, one open reverse form at a time

### 2026-12-22: Phase 0A slice 2, Super Admin console (`0a-platform`)
- `/platform` summary, schools list (search, cards/table), school detail (branding preview, module switches with limits, suspend/reactivate), feature flags (off/pilot/general/retired + pilot schools); mock client state only
- Pipeline: fss-frontend → fss-pwa-mobile PASS (2 layout fixes) → fss-qa **READY FOR OWNER** (unit 12/12, e2e 44/44)
- Handoff: `docs/handoffs/0a-platform.md`. Commit `0e431c7`
- Later (non-blocking a11y notes in handoff): unique labels on flag Stage selects, switch track contrast, chip list for many schools

### 2026-12-22: Phase 0A slice 1, app shell (`0a-shell`)
- Built `apps/web` (Next.js 16 + TS + Tailwind v4) in a pnpm monorepo: two mock schools with their own branding and modules, mock login per role, role menus that hide modules that are off, per-school PWA manifest + icons, 360px layout, i18n skeleton, `formatRupees` paisa helper
- Pipeline: fss-frontend → fss-pwa-mobile (2 send-backs: prefetch switched school; switcher showed stale school; both fixed) → fss-qa **READY FOR OWNER** (unit 9/9, e2e 28/28 on production build)
- Handoff: `docs/handoffs/0a-shell.md`. Commit `f8250e7` on `feature/phase-0a-prototype`
- Open for owner: product name (now `FSS LMS` placeholder in `apps/web/lib/platform.ts`, used only for "Powered by")
- **Next:** slice 2 `0a-platform`

### 2026-12-22: Planning & design (no code yet)
- Reviewed a competitor school portal (admin side, read-only): 20 modules, ~80 pages → `docs/reference-portal-feature-analysis.md`
- Designed multi-tenant DB (shared Postgres + RLS, dedicated DB later), Phase-1 schema (~30 tables) → `docs/DB-ARCHITECTURE.md`; visual ERD → `docs/erd/index.html`
- Designed attendance (all methods, school chooses; teacher save → parent alerts) → `docs/ATTENDANCE.md`
- Designed parent portal incl. namaz tracker, bank-screenshot verification → `docs/PARENT-PORTAL.md`
- Owner inputs checklist → `docs/KICKOFF-CHECKLIST.md`
- Locked decisions recorded in `RULES.md`: per-school logins; branch-scoped roles in Phase 1; PKR stored as paisa; dedicated DB later; audit on every change; fee records never edited; modular + white-label; monorepo
- Added RULES R0 (core idea: multi-tenant, white-label, everything add-on based) and R9 (Super Admin console: all schools, per-school services, staged feature rollout pilot → all); Super Admin v1 added to M1 and to the Phase 0A prototype
- Plan consolidated into `PLAN.md` (Phases 0–3). Old `PROJECT-PLAN.md` and `ACTION-PLAN.md` merged into it and removed
- Decision: school admin sets name, logo, colours and HD images in Settings; these feed the app and the school website we host (RULES R5.5)
- Decisions: Docker for local only; testing on Vercel + Neon free tier; production on our own server with self-hosted PostgreSQL; OpenAI for AI features; only two app folders (`apps/api`, `apps/web`, with the PWA inside web) (RULES R6)
- Agent team added in `.claude/agents/` (fss-backend, fss-frontend, fss-pwa-mobile, fss-security, fss-qa); pipeline + handoff template in AGENTS.md and `docs/handoffs/_TEMPLATE.md`
- **Next:** start Phase 0A
