# Handoff: M1 slice 3: Super Admin platform API (schools, plans, modules, flags, suspend, 2FA, audit)

- **Milestone:** M1
- **Branch:** feature/m1-auth (M1 branch; slices are commits)
- **Feature flag:** none (platform core)
- **Goal (one line):** a super admin (with 2FA) creates a school with its first admin, turns a module on for one pilot school only, and every platform action is in the platform audit log
- **Status:** backend ☐ · frontend n/a (UI is slice 4 `m1-platform-ui`) · pwa-mobile n/a · security ☐ · qa ☐ · owner ☐

**Keep it short (later agents read this file):** ≤ 40 lines per section; verdict first; bullets; file paths not snippets; command + pass/fail counts.

## Scope (lead, 2026-12-23)
Design refs: RULES R9 (items 1–6, 10), R1, R3; `docs/DB-ARCHITECTURE.md` §2 DB roles (`fss_platform`), §5 control DB; PLAN M1 done-criteria. Existing control tables from 0B (`tenants`, `tenant_domains`, `tenant_branding`, `tenant_modules`, `feature_flags`, `feature_flag_tenants`): extend, don't duplicate.
1. **Separate service** (R9 "own role; never reachable from a school's portal"): its own ASGI app (e.g. `app/platform/` + `app.platform_main:app`), own compose service on `127.0.0.1:8001`, own DB URL as new role `fss_platform` (BYPASSRLS per DB-ARCHITECTURE §2; grants only what it needs; no superuser), own JWT secret + audience. The school API never mounts platform routes; platform tokens are refused by the school API and vice versa (test both).
2. **Super admins:** `super_admins` (email, argon2 password, TOTP secret, status). No signup endpoint: bootstrap with a CLI script (dev seed creates one dev super admin). **TOTP 2FA required** (login → TOTP step; first login enrols TOTP); lockout as in m1-auth; argon2 off the event loop.
3. **Platform audit log:** `platform_audit_log` append-only (no UPDATE/DELETE grant): actor, action, target tenant, before/after (no secrets), reason, time, IP. Every platform write logs one row; read endpoint for super admins.
4. **Schools:** list + search + filter by status (trial/active/suspended) with counts available today (branches, users, last login); detail; **create/onboard** in one transaction: tenant, primary domain, branding, Main Campus branch, `seed_system_roles`, current academic session, first admin user (temp password, must change, never returned except shown once to the super admin), plan → modules. Slug/host unique platform-wide; validate host format.
5. **Branding** update (name, colours, logo URL same-origin rule as 0B; no file uploads yet).
6. **Plans:** `plans` (name, modules + limits jsonb) CRUD; assign a plan to a school (`subscriptions` minimal: tenant, plan, status, starts_on); per-school module overrides on top (`tenant_modules` enabled + limits).
7. **Feature flags:** set stage `off → pilot → general → retired`; add/remove pilot schools; instant off. Reuses `enabled_feature_flags()` semantics.
8. **Suspend / reactivate:** suspended school: logins and refresh refused, existing sessions stop working, data kept (test).
- **Out of scope:** billing/invoices (R9.7), impersonation/support tools (R9.8), announcements (R9.9), `tenant_secrets`, file uploads, UI (slice 4), rate limits (deploy slice).

## Backend

**Verdict: DONE, ready for security.** 128 API tests pass (107 old + 21 new: `tests/test_platform.py`, 2 in `test_openapi.py`); `make lint` clean; clients regenerated. Nothing committed.

**What changed**
- Migration `0006_platform.py`: `super_admins`, `plans`, `subscriptions` (tenant table: RLS forced + audit triggers, no fss_app grant; one active per school), `platform_audit_log` (append-only, INSERT/SELECT only). Explicit minimal grants for `fss_platform` (no grant on refresh/reset tokens or `audit_log`; no DELETE on school data; no INSERT on `super_admins`).
- DB role `fss_platform` (LOGIN, NOSUPERUSER, **BYPASSRLS**, not owner) is created by `infra/postgres/init/01-roles.sh` (needs superuser); the migration fails with a clear message if it is missing. Existing dev DB: I created it once with `docker exec ... psql -U postgres` (see script).
- Separate service `app/platform_main.py` + `app/platform/` (auth, schools, plans, flags, audit, security, config). Compose service `platform` on 127.0.0.1:8001, direct to Postgres (PgBouncer only knows fss_app). School API mounts nothing of it (tested both ways).
- Endpoints (all `/platform/v1`, auth by default, a test hits every one without a token): `POST /auth/login`, `POST /auth/totp`, `GET /auth/me`, `POST /auth/logout`; `GET/POST /schools`, `GET /schools/{id}`, `PATCH /schools/{id}/branding`, `POST /schools/{id}/suspend|reactivate` (reason required); `GET/POST /plans`, `GET/PATCH/DELETE /plans/{id}`, `PUT /schools/{id}/plan`, `PUT /schools/{id}/modules/{key}`; `GET/POST /flags`, `PUT /flags/{key}/stage`, `PUT|DELETE /flags/{key}/pilots/{tenant_id}`; `GET /audit`.
- Touched shared code: `core/tenancy.py` (`set_platform_context`, `client_ip` made public), `core/rbac.grant_role` (explicit tenant filter, see security note), `openapi_export.py` (`--platform`), Makefile/CI/compose env, `scripts/` is now a package.
- Client: `packages/api-client/openapi-platform.json` + `src/schema-platform.d.ts` (separate from the school schema; `make gen-client` makes both).

**Run it**
- New env (dev placeholders appended to the scratchpad script; compose uses `:?set in .env`): `FSS_PLATFORM_PASSWORD`, `PLATFORM_DATABASE_URL`, `PLATFORM_JWT_SECRET` (must differ from `JWT_SECRET`, >= 32 chars, checked at start). **Lead: add these three to `.env.example` (I did not touch it; it is untracked and was not mine).**
- `make dev` (builds + starts platform), `make migrate`, `make seed`, `make test-api`. Platform health: `curl 127.0.0.1:8001/health`; docs at `/docs` only when APP_ENV=local.
- Dev super admin (seed): `super@fss.localhost` / `fss-dev-super-2026`; TOTP secret fixed `JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP` (add to an authenticator app). Dev code: `cd apps/api && python -m scripts.platform_admin totp super@fss.localhost` (APP_ENV=local only). New admins: `FSS_SUPERADMIN_PASSWORD=... python -m scripts.platform_admin create <email>` (prints TOTP secret once; owner URL).
- Login = `/auth/login` (email+password) -> 5-min challenge -> `/auth/totp` (code) -> 30-min access token. A code works once; 5 failures lock 15 min.

**Assumptions (safer option chosen)**
- Scope said "first login enrols TOTP". I made the CLI/seed create the secret instead: enrolling at password-only login would let a stolen password enrol the attacker's authenticator. So 2FA is mandatory from the first login.
- No refresh token for platform sessions (re-login with TOTP after 30 min); `logout` kills all sessions via token version.
- Suspend relies on the existing host check (suspended school -> 403 on every school route incl. login/refresh/existing tokens); reactivation makes old unexpired tokens work again.
- Plan assignment: plan modules switch on with plan limits (overwrites earlier per-school overrides of those modules); modules only in the old plan switch off; other overrides kept. Plan edits do not change schools already on it.

**For fss-security**
- `fss_platform` has BYPASSRLS: every platform query must filter by tenant itself. Real bug caught: `grant_role` selected the role across all schools (FK failure); fixed with an explicit tenant filter. Please review all `app/platform/*.py` SQL for missing tenant filters, and the `audit_log` trigger path (`db.scope(tenant)` before school-table writes).
- TOTP secret is stored in plain text in `super_admins` (DB only reachable by owner/platform role). Encrypt-at-rest needs a key + dependency: not done.
- Platform tokens: own secret + audiences (challenge vs access), no `tid`; school tokens refused (tested). Temp admin password is returned once with `Cache-Control: no-store`, never stored/audited.
- No rate limit on the platform login beyond lockout (deploy slice); lockout is per account, not per IP. Platform service must stay off the public internet / behind VPN or IP allow-list.

**What fss-frontend (slice 4) needs**: use `schema-platform.d.ts`; login is a 2-step form; show `temporary_password` once with a copy button; suspend/reactivate need a reason; list supports `q`, `status`, `limit`, `offset`; pilot schools come embedded in `GET /flags`.

**Known gaps**: no password-reset/disable/invite-super-admin endpoints (CLI only); no flag delete/description edit; no host/domain change after onboarding; `last_login` is the latest school-user login only; teardown of test fixtures is best-effort for plans/flags.

## Security

**Verdict: PASS** (no critical/high). Medium/low items below can land in a later slice; M1/M2 are fine with VPN/IP allow-list in front of the platform service (backend note) as a deploy requirement.

**Checked, OK**
- BYPASSRLS SQL: every tenant-table statement in `app/platform/*.py` filters by tenant id itself (summary subqueries, domains, branding, modules, subscriptions, pilots, status). Inserts take `tenant_id` from `db.scope(tid)` defaults (`seed_system_roles`, `grant_role` now filtered); empty scope fails NOT NULL (fail closed). `audit_log_row()` (SECURITY DEFINER, owner under FORCE RLS) uses the row's tenant_id, so a scope mismatch errors instead of writing into another school's log. All school-table writes run after `db.scope(<same tenant>)`.
- Grants: `fss_platform` NOSUPERUSER/NOCREATEROLE, owns no table, no grant on `audit_log`/refresh/reset tokens, no DELETE on school data (only `feature_flag_tenants`, `plans`), `platform_audit_log` INSERT/SELECT only; fss_app has no access to the 4 new tables (tests prove both).
- Token separation both ways (own secret, aud `fss-platform` / `fss-platform-2fa`, `ver` check; school tokens lack `aud` and `tid`-less tokens are refused by school API); forged school-secret token refused. School API mounts no `/platform` route; platform mounts no school route.
- TOTP: RFC 6238 ±1 step, `compare_digest`, `last_totp_step` + `FOR UPDATE` blocks replay/race; challenge token can't be used as an access token; 5 failures (password or code) lock 15 min; argon2 off the loop; disabled status checked after password verify (no oracle); unknown email burns verify time.
- Onboarding: one transaction, slug/host regex + unique (409), temp password 96-bit, returned once with `no-store`, not in `platform_audit_log`; `users` audit trigger redacts `password_hash`.
- Suspend: school host check refuses login/refresh/existing tokens (test). Every write audits one row, no secrets; reads don't. `/docs` only APP_ENV=local (default production). Compose binds 127.0.0.1:8001. No string-built SQL (LIKE input escaped). `.env` git-ignored.

**Findings**
- **M1 medium** `migrations/versions/0006_platform.py:69`: TOTP secret in plain text. Attack: DB backup/dump leak gives second factor of every super admin (password hash still needed). Fix: encrypt at rest with a key from secret manager (envelope/Fernet) before production. Owner: fss-backend (deploy slice).
- **M2 medium** `app/platform/config.py:36`: "secret must differ" check silently skipped when the school settings can't load, which is the normal case for a standalone platform container in prod. Fix: also compare in the school API startup (it can read `PLATFORM_JWT_SECRET` if set), or a deploy check. Owner: fss-backend.
- **L1 low** `0006_platform.py:39,44`: table-wide SELECT on `users` (incl. `password_hash` of every school) and UPDATE on all `super_admins` columns. Fix: column grants (`users`: tenant_id, id, last_login_at + insert; `super_admins`: counters/step/version/last_login only). Owner: fss-backend.
- **L2 low** `app/platform/auth.py:102`: 429 returned before password check reveals an email exists while locked; anyone knowing an admin email can keep it locked (DoS). Fix: with the deploy-slice IP rate limit, return 401 for locked until password verifies. Owner: fss-backend.
- **L3 low** `app/platform/common.py:41`, `schools.py:244`: no reserved slugs/hosts (`admin`, `api`, `www`, platform's own host). Fix: deny list. Owner: fss-backend.
- **L4 low**: failed platform logins/lockouts are not in `platform_audit_log` (only success). Fix: log `admin.login_failed` (no password/code). Owner: fss-backend.
- **Note for slice 4**: no CORS on platform app yet; when added, explicit origin allow-list only, no `*` with credentials; keep token out of localStorage if possible.

**Commands**: `uv run pytest -q` (apps/api) 128 passed / 0 failed; `uvx pip-audit` (uv export) no known vulns; `pnpm audit --audit-level high` no known vulns.

## Backend (fix after security, 2026-12-23)

**Verdict: L1, M2, L3, L4 fixed.** `make migrate` ok (0007 applied; 0006 untouched), `make test-api` 131 passed / 0 failed, `make lint` clean. OpenAPI unchanged (no gen-client needed).
- **L1** `migrations/versions/0007_platform_column_grants.py`: `fss_platform` on `users` has SELECT (tenant_id, id, last_login_at) and INSERT (tenant_id, username, email, password_hash, must_change_password) only; on `super_admins` UPDATE only the 6 login/counter columns. Test: `test_platform_role_cannot_read_password_hashes`.
- **M2** `app/platform/config.py` compares against the `JWT_SECRET` env var directly (before the optional Settings load); `app/core/config.py` school startup refuses when `PLATFORM_JWT_SECRET` env is equal. Test extended in `test_platform_secret_must_differ_from_school_secret`.
- **L3** `RESERVED_NAMES` in `app/platform/common.py` (admin, api, www, platform, app, mail, static, assets, cdn, login, auth), checked on slug and the host's first label, plus new optional `PLATFORM_HOST` setting; `POST /platform/v1/schools` returns 422. Test: `test_reserved_slugs_and_hosts_are_refused`.
- **L4** `app/platform/auth.py`: password and TOTP failures write `admin.login_failed` (target "password"/"totp") and lockout writes `admin.locked` to `platform_audit_log`; no password/code stored. Unknown emails are not logged (no actor id). Test: `test_failed_logins_and_lockout_are_audited`.
- **Known gaps (deferred to deploy slice):** M1 (TOTP secret encrypted at rest), L2 (429-before-password reveals existing email / lock DoS; needs IP rate limit). Set `PLATFORM_HOST` in prod.

## Security re-check (2026-12-23)

**Verdict: PASS.** L1, M2, L3, L4 closed; M1, L2 stay deferred to the deploy slice as agreed.
- **L1 closed**: live DB at 0007: `fss_platform` has no table-level grant on `users` (relacl only fss_owner/fss_app), no PUBLIC grant, no role membership; `has_column_privilege(users.password_hash, SELECT)` = false; on `super_admins` UPDATE of `password_hash`/`totp_secret`/`email` = false. Onboarding INSERT ... RETURNING id and list counts work with the column grants (tests green).
- **M2 closed**: platform startup compares `JWT_SECRET` env directly before the optional Settings load; school startup refuses an equal `PLATFORM_JWT_SECRET`. Both `check_safe_to_start` are called in `main.py` / `platform_main.py`.
- **L3 closed**: `_host` lowercases, strips spaces and trailing dot, regex rejects port/scheme; probes `ADMIN.fss.pk.` -> `admin.fss.pk` (refused), `admin.fss.pk:443` rejected. Slug regex is lowercase-only. Note (info): `PLATFORM_HOST` itself is not `rstrip(".")`-normalized in `schools.py:235`; set it without a trailing dot.
- **L4 closed**: `admin.login_failed` (target `password`/`totp`) and `admin.locked` rows carry no password, code or token.
- **Command**: `uv run pytest -q` (apps/api) 131 passed / 0 failed.

## QA

**Verdict: READY FOR OWNER** (API only; no bugs found in this slice). Tested through the real HTTP APIs (platform :8001, school :8000).
- New spec `apps/web/e2e-api/01-platform-api.spec.ts`: 12 tests (11 run + lockout, which needs a throwaway admin via `QA_LOCK_EMAIL`, otherwise skipped). Passed 12/12 with it, 11 + 1 skipped without.
- Covered: 2-step login (wrong password, wrong code, same error for unknown email, challenge not usable as access token, replayed code refused), school token refused on platform and platform token refused on school API, no-token 401 on every group, reserved/bad-host/duplicate slug refused, onboarding (no-store, temp password once, never readable again, Urdu long name), first admin must change password -> Main Campus + 4+ system roles + current session, same username in another school does not work, branding in public `/tenant` (bad colour / external logo refused, other school unchanged), plan -> modules on, per-school override off -> `/students` refused and `/tenant` hides it, flag off -> pilot (new school only; al-noor and city-grammar not) -> general -> off instantly, suspend (login, refresh, old tokens 403; other schools fine; data kept) -> reactivate works, list/search/status filter/limits, audit log row per action with no passwords/hashes and IP set, lockout after 5 failures + `admin.locked` row, logout kills the session.
- `make test`: API 131 passed / 0 failed; web unit 73 passed. `make e2e`: 89 passed. `pnpm e2e:api`: 33 passed, 2 skipped (lockout without env; "API down" case), 0 failed.
- Note: the first API-mode run had 1 failure (`auth-api` first-login test) caused by dirty dev users left by earlier runs (al-noor teacher password changed), not by this slice. After resetting the users it passed. Rerunning the platform spec within 30 s of a previous run can fail on the replay check (the same TOTP step is refused, as designed).
- Not tested (out of scope / deferred): UI, platform rate limit, M1 (TOTP encrypted at rest) and L2 (429 reveals a locked email), both already listed as deferred by backend/security. Mobile 360px not applicable (no UI).
- Bugs: none.
- Cleanup done (owner role via `docker exec ... psql -U postgres`, replica mode): all `qa-*` schools, `qa_*` plans/flags, their platform audit rows and the throwaway `qa-lock` admin removed. Dev users (admin/principal/accountant/teacher/parent in both schools) reset to the seed password, teacher `must_change_password` true, counters cleared; all 10 log in with the seed password. Users made by the older roles spec were left.

**How to try it (owner)** (APP_ENV=local stack up; dev TOTP code via `cd apps/api && uv run python -m scripts.platform_admin totp super@fss.localhost`)
1. `curl -s 127.0.0.1:8001/platform/v1/auth/login -H 'content-type: application/json' -d '{"email":"super@fss.localhost","password":"fss-dev-super-2026"}'` -> `challenge_token`
2. `curl -s 127.0.0.1:8001/platform/v1/auth/totp -H 'content-type: application/json' -d '{"challenge_token":"<token>","code":"<6 digits>"}'` -> `access_token` (30 min)
3. `curl -s 127.0.0.1:8001/platform/v1/schools -H "Authorization: Bearer <access_token>"`; create: `POST /platform/v1/schools` with `{"slug":"demo-school","name":"Demo School"}` (response shows the admin's temporary password once); then log in at `127.0.0.1:8000/api/v1/auth/login` with header `X-Tenant: demo-school`, username `admin`.
4. Flags/plans/suspend/audit: `/platform/v1/flags`, `/plans`, `/schools/{id}/suspend`, `/audit`. Spec as a worked example: `pnpm --filter web e2e:api`.
