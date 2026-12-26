# PROGRESS

Where we are and what is next. Keep this file short: **current status + open items + log of the current milestone only.** When a milestone closes, move its log entries to [docs/progress-archive.md](docs/progress-archive.md) (history of Phase 0A/0B is there).

Entry format: date · milestone · what changed · decisions · next step (5 bullets max).

---

## Current status
- **Phase:** 1. M1 slices done; demo-sprint cores of M2/M3/M4 done; deferred M4 fee items done; rest of M2/M3 in progress
- **Now:** demo sprint + `m4-demo-fixes` READY FOR OWNER (see [docs/demo-sprint.md](docs/demo-sprint.md)). M4 deferred slices `m4-fees-discounts`, `m4-fees-reports`, `m4-fees-pdf` and `m4-fees-integrity` (nightly check, R4.6) all READY FOR OWNER. M3 `m3-staff-attendance` READY FOR OWNER; M2 `m2-import`, `m2-owner-decisions`, `m2-parent-login`, `m2-class-parent-logins` READY FOR OWNER. M5 `m5-parent-views` (parents see attendance and fees) and M3 `m3-attendance-alerts` (phone alerts to parents) READY FOR OWNER. M3 `m3-leave-requests` (parent asks, school decides) READY FOR OWNER. **Next:** M3 offline attendance, then staff leave and the rest of M2 (registration wizard, staff profile, teaching assignments), then M5
- **Owner decisions pending:** (1) may a principal grant/remove the admin role (now yes, R2.3 same level; security L1)? (2) keep login counters (`last_login_at`, `failed_login_count`) out of the `users` audit log? (3) should branch-scoped staff with `users.view` see only their branch's users, and should phones be masked (R8)? (now: whole school, unmasked; `m1-school-ui` security L3)
- **Branch:** `feature/m3-leave-requests` ← `feature/m3-attendance-alerts` ← `feature/m5-parent-views` (parent views + merged class logins) ← `feature/m2-class-parent-logins` ← `develop` = `feature/m2-parent-login` (parent logins + merged `feature/m2-owner-decisions`) ← `feature/m2-import` (student import + merged `feature/m3-staff-attendance`) ← `feature/m4-fees` ← `feature/m2-academics` ← `feature/m1-auth` ← `feature/phase-0b-foundation` ← `feature/phase-0a-prototype`. Owner wants every finished phase on GitHub (2026-12-25) and pushes it; up to `m2-import`, `m3-staff-attendance` and `m2-parent-login` is pushed, `m2-class-parent-logins`, `m5-parent-views`, `m3-attendance-alerts` and `m3-leave-requests` are not
- **Blocked on owner:** `git push` of `feature/m2-class-parent-logins`, `feature/m5-parent-views`, `feature/m3-attendance-alerts` and `feature/m3-leave-requests`; three `VAPID_*` values in `.env` (and empty in `.env.example`) for phone alerts; check that the untracked `.env.example` holds no real secrets before it is committed (agents may not read it)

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

## Open items carried forward
**Before any non-local deploy:** `m2-parent-login` security: S1 pass the real visitor address from our edge (trusted only from that peer, API port private) and count waiting logins per address across all schools (today every visitor looks like the web server, so 20 waiting logins is a whole school's cap and 200 the total); S2 per-IP limit at the edge for all requests (not only sign-in, incl. the web's `/login`) plus a limit per signed-in user: one parent's 60 parallel reads slow every school (`m5-parent-views` V1); platform: encrypt TOTP secrets at rest (M1), locked-email 429 leak / lock DoS (L2), set `PLATFORM_HOST` (no trailing dot), keep the platform service behind VPN/IP allow-list, CORS explicit origins (see `docs/handoffs/m1-platform-api.md`); add `FSS_PLATFORM_PASSWORD`, `PLATFORM_DATABASE_URL`, `PLATFORM_JWT_SECRET` to `.env.example` (owner); `m1-auth` security M3 per-IP rate limits on login/forgot/reset + invalidate older reset links; L1–L5 and the two re-check lows (dummy hash at startup, login `lock_timeout`), see `docs/handoffs/m1-auth.md`; C2 school from visited host only + trusted host forwarding (see `docs/handoffs/0b-api-client.md`); C4 close `/docs`, `/redoc`, `/openapi.json` outside local; S1/S2 pin CI actions by SHA + `persist-credentials: false`; S4 narrower Makefile export; SecretStr DB URL; Redis password.

**M4/attendance open items:** per-user limit on CSV downloads (before go-live); deploy: run migration 0012 with the API outside school hours, set `LOGO_BASE_URL` for production, Pango in the image, size the server for class PDFs; DB-level guard on attendance `section_id`; stale role page can restore a removed right (`iam.py`); effect of a branch transfer on reports + store branch on challans/payments; generate does not re-check previewed amounts; defaulters not paged; one class print per school at a time; a closed browser does not stop a PDF render; Urdu names small/light on PDFs; browser Back drops unsaved attendance taps; module `students` off sends office users to `/teacher`; no school theme/branding settings screen yet. **Fee check:** separate `fss_worker` DB role and a private, password-protected Redis before the first live school (security S7, S3); keep the PgBouncer pool well above the number of parallel checks (R1); no way to mark a counter gap as explained (R2); Arq is in maintenance-only mode, review before adding more jobs; late-approved discount wording; `auth unavailable` seen once under heavy load, not reproduced; no alert outside the app.

**Import / staff attendance open items:** on routes with the short lock wait any lock over 2.5 s says "an import is running"; attendance is refused with that message for the seconds an import runs (idea: a weaker section lock); import slows as the school grows (12 → 26 s at ~20,000 students); fee reports may wait for worker threads (not measured); at deploy: proxy body and time limits, DB pool vs. processes × import turns; feature flags for import and staff attendance before the first live school (R9; parent logins have `parent_portal`); imported rows in backups (retention); nightly jobs do not catch up after downtime; night shifts across midnight, leaving dates and holidays not supported; out of scope: second guardian, XLSX, updating existing students by file. Specs 11/14 need `PLATFORM_URL` on a private stack.

**Import lows (owner):** semicolon file gets an unclear message; Excel plain "CSV" turns Urdu into "????" and still says Ready; a phone without its leading zero is accepted; searched names are in API access logs.

**Parent login open items (low):** an admin-disabled login can be re-enabled by the office, and a guardian record can be edited into another person while the login stays (P8); a parent with children in two families gets two logins; a guardian unlinked from their only child is on no student page (relink from a sibling); queue limits are per process; `POST /users` and platform login still hash while holding a DB connection; no offline page or bottom nav for parents yet (M5).

**Parent views open items (low):** parent PDF lane answers 503 when parents of several schools print at once, resize before many schools (V3); if a token is revoked early the chosen child is lost (W1, accepted); attendance shows the current session only.

**Attendance alerts open items (low):** real phone test; school icon is redrawn on every request and an Urdu/emoji short name may fetch a font from outside (W3, before go-live); no "turn off on all my phones" (L5); a worker without the private key is not shown to the office; ten schools with hanging pushes at once fill the send slots; `pillow` CVE-2026-137940 has no fixed version yet; clearing a mark sends no correction (no screen can clear one).

**Leave requests open items (low):** a teacher who is also a parent is recognised by login, phone or CNIC, so with none of these on record they could decide their own child's request, and the refusal lets staff guess a match (N1); after sign out the old page's data stays in the browser document until a full reload, not on screen (N4); run `ANALYZE` after a bulk import or restore (L4); leave reasons stay in `audit_log` (retention, owner); a request for a child not yet enrolled cannot be decided; `test_parallel_resets_leave_other_schools_alone` and spec 40 are timing-sensitive on a busy PC. Delete by hand: `apps/api/tests/env.sh`, `apps/web/e2e-api/fake-push/cacert.pem/` (worktree `m5-parent`).

**Lead defaults 2026-12-26, owner may change:** alert text has a time only when saved before 11:00; alert rows are kept 90 days; no alert for leave.

**Answered 2026-12-25 (RULES R11):** cap, discount reasons, reversals, family slip, staff attendance and its report. Still open: only principal/admin approve discounts, never their own request; a one-branch manager sees the whole school's student count.

**Owner questions:** product name (placeholder `FSS LMS` in `apps/web/lib/platform.ts`); may accountants register students (now yes); may schools read audit history (now no).

**Later (non-blocking):** slice 3 must call `seed_system_roles` when creating a school (+ test); `m1-school-ui` lows (cap unknown API error text; per-permission branch scope; user display name, `/users` paging, single-session GET); e2e leaves "E2E …" branches/roles/sessions in al-noor (SQL DELETE blocked by `audit_stamp`; current session is an E2E one); `make seed` doesn't reset dev users' password/lock (optional backend change); delete untracked `apps/web/pw.manual.tmp.config.ts` (QA temp file; agents can't `rm`); `pnpm e2e:api` webServer timeout (240 s) too short on this machine; API-mode e2e can't run twice in a row (locks `city-grammar/principal`, changes dev passwords, creates schools/plans/flags the API can't delete): needs a dev reset script; spec 05 failed once at the TOTP step (not reproduced); delete unused `apps/web/components/area-home.tsx`; `/health/db` timeout when Postgres is down behind PgBouncer; platform audit log for module/flag changes (M1 slice 3); a11y notes in `0a-*` handoffs.

---

## Log (current milestone)

### 2026-12-26: M3 student leave requests (`m3-leave-requests`)
- Parent asks for leave per child and may withdraw it; office or class teacher approves, or rejects with a note; the marking sheet starts an approved child on Leave. Flag `leave_requests` (off); migration 0023 (`student_leave_requests`, `btree_gist`)
- Unusable text (lone surrogates) and NaN/Infinity now give 422 instead of 500 on the school API (the platform API still gives 500)
- Pipeline: security PASS, mobile PASS, qa **READY FOR OWNER**
- API suite 396 passed; vitest 241; mock e2e 89; API-mode 327 passed + 3 skipped (API and API-mode not in one pass: setup errors and slow-PC timeouts rerun green)
- Not tested: a real phone, iOS, a screen reader, load

### 2026-12-26: M3 attendance alerts to parents (`m3-attendance-alerts`)
- Saving today's sheet queues one alert per child and parent login; the worker sends it by Web Push after the undo window (0-30 min, default 5), corrections after that; parents turn alerts on per phone and may mute "present" only; office sees waiting/sent/failed/not reached. Flag `attendance_alerts` (off); migration 0022; `VAPID_*` env
- Pipeline: security PASS (teacher scope and one school delaying others fixed), mobile PASS, qa **READY FOR OWNER**
- API suite 369 passed; vitest 233; mock e2e 89; API-mode 307 passed + 3 skipped (3 test/setup failures rerun green). Real chain tested with a fake push service (`e2e-api/fake-push`)
- Not tested: a real phone or push service, iOS, https

### 2026-12-26: M5 parents see attendance and fees (`m5-parent-views`)
- Parent home per child (today's mark, dues), attendance month, challans, payments, challan PDF; read only, linked children only, same figures as the office. Flag `parent_portal` + modules `attendance` / `fees`; no migration
- Pipeline: security PASS (API and web), mobile PASS, qa **READY FOR OWNER** on the code merged with class logins
- API suite 328 passed; vitest 200; mock e2e 89; API-mode 283 passed + 3 skipped (2 test-side failures fixed and rerun). The "no current session" text on Parent logins was seen in a browser
- Not tested: real phone, installed app, offline, load

### 2026-12-26: M2 parent logins for a whole class (`m2-class-parent-logins`)
- Office picks a section, makes logins for all its parents (10 per request, result per parent) and prints slips, 8 per A4; temporary passwords expire after 14 days (closes P7). Flag `parent_portal`; migration 0021, not applied to dev yet
- Pipeline: security PASS after C1-C4 (parents could slow other schools' batches; lock order in refresh); mobile PASS; qa **READY FOR OWNER**
- API suite 320 passed; vitest 195; mock e2e 89; API-mode 268 passed, 3 failed on test setup (rerun 14/14), 3 skipped.
- Not tested: real phone, Android/iOS print dialog, Android Back with slips on screen (may leave without asking)

### 2026-12-25: M2 parent logins (`m2-parent-login`)
- Office creates, resets, disables and enables a guardian's login (one-time password, print slip), links siblings, removes a wrong guardian; the parent gets `/parent` with only their own children. Flag `parent_portal` (off); migrations 0019, 0019a
- Pipeline: security BLOCK (a one-branch manager could take over a parent with a child in another branch; parallel resets/logins stalled every school) → fixed, PASS; login answers and timing no longer show whether a phone has an account; mobile PASS; qa **READY FOR OWNER**
- On the merged code: API suite 308 passed + 2 skipped; vitest 190; mock e2e 89; all API-mode specs pass (two spec faults fixed and rerun). Not tested: real phone, installed PWA, real print dialog, several API processes

### 2026-12-25: Owner decisions (`m2-owner-decisions`, RULES R11)
- Student cap warns and never blocks (school, import, Super Admin console); discount reasons only with `fees.waive`/`fees.approve` in the student's branch; staff report "only absent or late" filter + desktop table; switching a module keeps its limits. Migration 0020
- Pipeline: security PASS (low O1 fixed), mobile PASS, qa **READY FOR OWNER**

### 2026-12-25: M2 student import from CSV (`m2-import`)
- Upload → check every row → confirm → all or nothing, up to 2,000 rows; families matched by CNIC / family number, unsure matches are asked; error file, template, rows deleted after import/discard/expiry; 20 uploads/hour, 60/day. Migration 0017; heavy requests queue (`core/gate.py`); 3 MB body cap app-wide
- Pipeline: security BLOCK twice (DB connections held by uploads) → fixed, PASS; mobile PASS; QA SEND BACK (forms during an import said "could not reach the server" although saved) → writes now answer in 2.5 s with nothing saved (`core/locks.py`), screens say so; security PASS → qa **READY FOR OWNER** (browser: 6 during a live import, 97 regression, mock 89)
- Full API suite 287 passed + 2 skipped; vitest 186. 2,000 rows: check 1-2 s, import 8-14 s. Not tested: a real Excel program, real phones, several API processes

### 2026-12-25: M3 staff attendance (`m3-staff-attendance`)
- Office sheet per branch and day, in/out times, late from the person's shift, nobody marks themselves without a visible "self-marked" note, monthly report + CSV; migration 0018
- Pipeline: security PASS, mobile PASS, qa **READY FOR OWNER** (47 browser tests; numbers checked by hand). Not tested on a real phone

### 2026-12-25: M4 nightly fee integrity check (`m4-fees-integrity`)
- New `worker` process (Arq, 02:00 Asia/Karachi) and `make fee-check`: re-adds every challan, payment, reversal and discount per school, stores the result, never repairs; migrations 0015, 0016. School: banner, "Last checked" line, findings page. Super Admin: status per school, counts only
- Pipeline: security PASS with 4 medium findings, fixed, re-check PASS; mobile PASS; qa **READY FOR OWNER** (api 234 passed + 2 skipped; vitest 163; mock e2e 89; API e2e 200 passed + 3 skipped). A scheduled run was seen on a throwaway worker
- Also: fee setup page builds a class's form only when opened (was unusable with 140 classes); a skipped challan number is handed back
- Limit: proves the ledger adds up, not that nobody altered it (`audit_log` is the evidence). Not tested: real phones, a run killed half-way

### 2026-12-24: M4 deferred slices, discounts + reports + PDF (`m4-fees-discounts`, `m4-fees-reports`, `m4-fees-pdf`)
- **Discounts + previous balance:** requests with maker ≠ checker, school approval limit (default 0), discount as a negative challan line, printed arrears lines; migrations 0013, 0014
- **Reports:** daily collection, month summary, defaulters, fee list, CSV downloads. **PDF:** three-copy challan, class print, family slip, receipt, school logo (WeasyPrint, killable workers, per-school limits)
- Pipeline: security BLOCK on reports (unbounded session length) → fixed, all three PASS; mobile PASS; QA SEND BACK on discounts (B1 lost reason after a dropped connection) → fixed → qa **READY FOR OWNER** for all three (API e2e 195 passed + 3 skipped; api 202 passed + 2 skipped on the host, PDF + report timing tests 15 passed in the image; mock e2e 89; vitest 145)
- Timing: class of 60 PDF 6-8 s on a quiet PC, 32-59 s under load; reports for 1,500 students under 1 s. Not tested: real printer/phone, installed PWA, Safari/Firefox, CSV in Excel, class near the 100-challan limit
- Not built: write-off of part-paid challans, sibling discount automation, late fees

### 2026-12-24: Demo sprint fixes (`m4-demo-fixes`)
- Fees: a refused cashier sees "Nothing was saved" with the other receipt; an unanswered payment survives a reload and can be checked, saved or forgotten; "Paid today" on the collect page; 20+ matches hint. Migration 0012: attendance keeps the section it was marked in. 10 s clock leeway for tokens
- Owner decisions: full guardian phone in defaulters for `fees.manage` (RULES R4.7), attendance stays with its section (R7.5)
- Dropdowns fell back to the old value after saving (section, school plan and others): fixed. Seed gives every demo school a current session. Dev DB reset; old one kept as `fss_backup_20261224`
- Pipeline: backend → security PASS → frontend → pwa-mobile PASS → qa SEND BACK (dropdown bug) → fixed, full suite re-run by the lead: **READY FOR OWNER** (api 172, web 118, mock e2e 89, API-mode e2e 147 + 3 skipped)
- Open: DB-level guard on `section_id` (security S2); deploy 0012 together with the API, outside school hours (S3); a cashier who ignores the warnings can still save an old attempt

### 2026-12-24: Demo sprint day 3, fees core (`m4-fees-core`)
- Migrations 0010, 0011 + module `fees`: fee heads, class fees, monthly challans, collection (oldest challan first, no over-payment), receipts, reversal, void, defaulters; insert/reverse-only ledger enforced by DB triggers and grants; new permission `fees.reverse` (admin/principal); fee screens in API mode
- Pipeline: backend → security PASS (S1, S4 fixed) → frontend → pwa-mobile PASS → qa **READY FOR OWNER** (api 164, web 112, mock e2e 89, API-mode e2e 139 + 3 skipped)
- **Fixed in `m4-demo-fixes`:** Q1 the second of two cashiers saving the same balance is not told that nothing was saved; Q2 a part payment repeated after a lost connection + reload is recorded twice (the idempotency key is lost on reload)
- Open lows: security S3 (store branch before any student branch change), S5, S6; frontend B1; defaulters not paged. Deferred: arrears lines (R4.5), nightly integrity check (R4.6)

### 2026-12-24: Demo sprint day 2, attendance core (`m3-attendance-core`)
- Migration 0009 `student_attendance`; module `attendance`: teacher marks own class (all present, tap absentees, save, same-day edit), office day view, past-day correction, monthly report; "office" = also `academics.manage` in the branch; school-timezone dates; unmarked is never shown as absent
- Also: M2 lows L6 and L7 fixed; unsaved-marks warning on in-app links; e2e specs 00/06 restore the current session; API e2e port configurable (`PORT=3210 pnpm --filter web e2e:api`, 3200 may be taken)
- Pipeline: backend → security PASS (L1 fixed) → frontend → pwa-mobile PASS → qa **READY FOR OWNER** (api 150, web 106, mock e2e 89, API-mode e2e 106 + 3 skipped)
- Open: security L3; B1 (module `students` off sends the office link to `/teacher`); Back button drops unsaved taps

### 2026-12-23: Demo sprint day 1, academics core (`m2-academics-core`)
- Migration 0008 + module `students`: classes, sections, subjects, families, guardians, students, enrollments, staff (RLS, audit, branch scope); API-mode screens for students, academics setup and staff; module off by default, on for al-noor in the seed
- Pipeline: backend → security → frontend → pwa-mobile → fixes → qa **READY FOR OWNER** (api 141, web 101, mock e2e 89, API-mode e2e 89 + 3 skipped); security re-check 2 PASS; QA-1 (long-name overflow) fixed afterwards, specs 10 + 11 re-run: 10 passed
- Open lows for fss-backend: **L6** families without students are unmasked for view-only users (fix before any import, student delete or family move); **L7** staff branch change does not re-check the linked login; also L1, L3, L4. Teachers see all sections, not only their own
- `make dev` / `make test-api` need `FSS_PLATFORM_PASSWORD`, `PLATFORM_DATABASE_URL`, `PLATFORM_JWT_SECRET` in the root `.env` (owner); until then the API suite runs on a throwaway Postgres with the CI values

### 2026-12-23: M1 slice 5, school settings screens (`m1-school-ui`)
- `/admin/settings`: users (create with one-time temp password, roles per branch, disable/enable), roles (permission matrix, system roles locked), branches, academic sessions (set current); menus/buttons from `/auth/me` permissions, branch pickers from `allowed_branch_ids`; API mode only (mock prototype unchanged)
- Pipeline: frontend → pwa-mobile PASS (spec 07, 360–1280) → security PASS (lows: raw unknown API error text, branch picker uses all-permission scope, `GET /users` not branch-limited) → qa **READY FOR OWNER** (api 131, web 93, e2e 89, API-mode e2e 74 + 3 skipped; specs 06–08)
- API gaps for later: no user display name, `/users` not paged, no single-session GET, per-permission branch scope in `/auth/me`

### 2026-12-23: M1 slice 4, Super Admin console (`m1-platform-ui`)
- Console wired to the platform API: 2-step login (password + TOTP), schools list/create (temp password shown once)/detail, plans + modules, flags, suspend/reactivate, audit log; own cookies (`Path=/platform`, SameSite=Strict)
- Host gating in `proxy.ts`: `/platform` only on `PLATFORM_HOST` (404 elsewhere), `/` there → 307 `/platform`; platform server actions refuse school hosts, school actions refuse the platform host (incl. forwarded actions)
- Pipeline: frontend → pwa-mobile PASS → security BLOCK (H1 platform actions on school hosts; M1/L3 fixed; re-check PASS) → qa **READY FOR OWNER** (api 131, web 85, e2e 89, API-mode e2e 62 + 3 skipped; new owner-flow spec 05)

### 2026-12-23: M1 slice 3, Super Admin platform API (`m1-platform-api`)
- Separate service `app.platform_main` on :8001, DB role `fss_platform` (BYPASSRLS, minimal + column-level grants, no access to password hashes), own JWT secret/audiences; school API mounts no platform routes
- Super admins (CLI/seed only) with mandatory TOTP; schools list/create/onboard (first admin, Main Campus, roles, session, plan)/branding/suspend/reactivate; plans + per-school module overrides; flags off → pilot → general → retired; append-only `platform_audit_log` (incl. failed logins). Migrations 0006, 0007
- Pipeline: backend → security PASS (L1 column grants, M2 secret check, L3 reserved names, L4 failed-login audit fixed; re-check PASS) → qa **READY FOR OWNER** (api 131, web 73, e2e 89, API-mode e2e 33 + 2 skipped)
- Dev super admin `super@fss.localhost` / `fss-dev-super-2026`; TOTP code: `cd apps/api && python -m scripts.platform_admin totp super@fss.localhost`

### 2026-12-23: M1 slice 2, roles + branches + sessions (`m1-roles`)
- Migration 0005: `roles`, `role_permissions`, `user_roles` (branch_id NULL = all), `academic_sessions` (one current), `branches.is_active`; `users` audit with `password_hash` redacted
- Permission catalog `<area>.view|manage` in code; 6 seeded system roles; `require_permission` + branch scope on every route (out-of-scope id → 404); escalation, self-change and last-admin guards; disable kills sessions; `/auth/me` returns roles/permissions/branches. Core, no flag. Backend only (UI in slice 5)
- Pipeline: backend → security PASS (M1 role-permission removal escalation, L2 system role rename, L3 branch activation scope fixed; re-check PASS) → qa **READY FOR OWNER** (api 107, e2e 89, API-mode e2e 22 + 1 skipped)

### 2026-12-23: M1 slice 1, users + login per school (`m1-auth`)
- Users/refresh/reset tables (RLS, per-school usernames), argon2id, JWT access + rotating refresh (httpOnly cookies), first-login password change, forgot/reset link (dev: API log), lockout, auth by default (T1 done)
- Pipeline: backend → frontend → pwa-mobile PASS → security PASS (M1 argon2 off event loop, M2 `FOR UPDATE` lockout race fixed; re-check PASS) → qa **READY FOR OWNER** (api 93, web 73, e2e 89, API-mode e2e 13 + 1 skipped)
- No `.env` yet: lead/QA ran with dev placeholders exported in the shell (scratchpad script), as in 0B
- Env note: `pnpm e2e:api` webServer can exceed 240 s on this machine; QA ran `next start` by hand

### 2026-12-22: Token-saving setup
- Old log entries → `docs/progress-archive.md`; this file now holds status + open items + current milestone only
- Subagents run on Sonnet (security stays on the main model); agents read only what the task needs; handoff sections capped (see `docs/handoffs/_TEMPLATE.md`)
- Pipeline lite for small changes (AGENTS.md); owner decision recorded in RULES.md

### 2026-12-22: Start M1
- Owner: start next phase; testing deploy (Vercel + Neon) after M1
- Branch `feature/m1-auth`, stacked on `feature/phase-0b-foundation`
- M1 slices: (1) `m1-auth` users + login + password change/reset + auth by default (T1) (2) `m1-roles` custom roles, permissions, branch-scoped user roles, branches + academic sessions (3) `m1-platform-api` platform role/DB access, super admins with TOTP 2FA, platform audit log, schools onboard/branding/plans/modules/flags/suspend (4) `m1-platform-ui` wire the Super Admin console (5) `m1-school-ui` login, users/roles/branches screens
- Defaults until the owner says otherwise: seeded roles per RULES R2.2; reset by email link (dev: link printed in the API log, no real email/SMS provider yet)
