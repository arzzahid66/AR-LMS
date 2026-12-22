# Handoff: Phase 0B slice 2: tenancy, RLS, audit, leak test

- **Milestone:** Phase 0B (backend foundation)
- **Branch:** feature/phase-0b-foundation
- **Feature flag:** n/a (core)
- **Goal (one line):** Two schools live in one database and provably cannot see each other's data: every request resolves its school from the host, runs inside a transaction with `SET LOCAL app.tenant_id / app.user_id`, RLS hides other schools' rows, and every change is stamped and audited.
- **Scope (follow `docs/DB-ARCHITECTURE.md` and RULES R1, R3 exactly):**
  - **Control tables** (not tenant-scoped, migration-managed): `tenants` (id uuid v7, slug unique, name, status trial/active/suspended, currency default 'PKR'), `tenant_domains` (host unique → tenant), `tenant_branding` (tenant_id PK, name, logo_key, primary/foreground colours, show_powered_by), `tenant_modules` (tenant_id, module_key, enabled, limits jsonb, enabled_by, enabled_at; PK (tenant_id, module_key)). Decide and document which of these the app role may read (resolution needs host → tenant lookup before a tenant is set) and how that is done without giving `fss_app` cross-tenant reads of school data (e.g. a narrow `SECURITY DEFINER` lookup function owned by `fss_owner`, EXECUTE granted only to `fss_app`, `search_path` pinned).
  - **One sample tenant table** to prove the pattern end to end, e.g. `branches` (tenant_id, id, name, …) with composite PK `(tenant_id, id)`, RLS ENABLE + **FORCE**, policy `tenant_id = current_setting('app.tenant_id', true)::uuid` for USING and WITH CHECK, missing/empty setting → no rows (never all rows). No other domain tables in this slice.
  - **Audit**: audit columns `created_by, created_at, updated_by, updated_at` filled by a trigger from `app.user_id`; writes without `app.user_id` are rejected (R3.1). `audit_log` table (append-only: `fss_app` gets INSERT only, plus SELECT only if needed and then RLS-scoped; no UPDATE/DELETE/TRUNCATE) with before/after jsonb, actor, table, row id, action, time, tenant_id; trigger on the sample table writes it. Before the first function: `ALTER DEFAULT PRIVILEGES … REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`.
  - **Reusable migration helper** (small Python function used inside Alembic migrations) that applies the tenant-table pattern: enable+force RLS, policy, audit trigger, grants to `fss_app`. So later modules call one helper instead of copy-pasting SQL.
  - **Tenant middleware / dependency** in `app/core/`: Host header → tenant via `tenant_domains` (dev: `<slug>.localhost` and an `X-Tenant` override **only when an explicit dev setting is on**); unknown host → 404; suspended tenant → 403. Opens the transaction and runs `SELECT set_config('app.tenant_id', …, true)` and `app.user_id` (dev: a fixed system/dev user id until auth in M1). **Never** session-level SET.
  - Seed (dev only, `make seed`): the 2 demo schools from the web mocks (`al-noor`, `city-grammar`) with domains, branding and modules matching `apps/web/mocks/tenants.ts`, plus a couple of branches each.
  - Endpoints: `GET /api/v1/tenant` (current school's public branding + enabled modules: what the web shell needs) and `GET/POST /api/v1/branches` (proves RLS + audit). Response shapes match the web mocks where they overlap.
  - **Leak test in CI** (R1.7): two tenants; tenant A cannot read/update/insert-into tenant B rows (direct SQL as `fss_app` and via API); no tenant set → zero rows; **two tenants on the same pooled connection back-to-back do not leak** (transaction-scoped settings); a test that fails if any table with a `tenant_id` column lacks ENABLE+FORCE RLS and a policy; role test also asserts `fss_app` owns no tables.
  - Carry-over fixes: `/health/db` gets a short statement/connect timeout (QA Q1); `DATABASE_URL` as `SecretStr` and engine created at startup (security S3); PgBouncer healthcheck uses `fss_app` (QA Q2).
- **Out of scope:** auth/JWT/users/roles tables (M1), module registry + feature-flag guard (next slice), super admin API, API client generation, web wiring, deploy.
- **Status:** backend ☑ · frontend n/a · pwa-mobile n/a · security ☑ · qa ☑ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

## Backend

_fss-backend, 2026-12-22_

### What changed
- Migration `apps/api/migrations/versions/0002_tenancy.py` (revises 0001; downgrade works)
- Migration helper `apps/api/migrations/helpers.py`: `tenant_id_column()`, `audit_columns()`, `enable_rls()`, `add_audit_triggers()`, `grant_app()`, and `tenant_table(table, *privileges)` = all of these in one call. Also `migrations/__init__.py`, so migrations can import the helper.
- `app/core/tenancy.py`: host → tenant resolution and the per-request tenant transaction (`CurrentTenantDB` dependency)
- `app/api_v1.py`: `GET /api/v1/tenant`, `GET /api/v1/branches`, `POST /api/v1/branches`
- `app/core/config.py`: `database_url: SecretStr`, `dev_mode` (default **false**), `dev_user_id`. `app/core/db.py` + `app/main.py`: the engine is built in the lifespan from `create_engine()`, with a 5 s connect timeout. `app/health.py`: `/health/db` is wrapped in `asyncio.timeout(3)`
- `apps/api/scripts/seed_dev.py` + `make seed`. AGENTS.md Commands has a new `make seed` row
- `infra/docker-compose.yml`: api `DEV_MODE: "true"`; the PgBouncer healthcheck now uses `-U fss_app -d fss`
- Tests: `tests/test_tenant_isolation.py` (13, DB-level leak + audit), `tests/test_api_tenancy.py` (9, via HTTP), conftest fixtures that create and delete two throwaway schools as the owner, role test extended, `/health/db` timeout test

### Tables (all have created_at/by and updated_at/by, filled by trigger)
| Table | PK | Notes | fss_app grants |
|---|---|---|---|
| `tenants` | `id` (uuidv7) | slug unique + format check, name, status (trial/active/suspended), timezone `Asia/Karachi`, currency `PKR`, db_route `pool` | SELECT |
| `tenant_domains` | `(tenant_id, id)` | host **unique**, lowercase check, is_primary | **none** (resolution via function only) |
| `tenant_branding` | `tenant_id` | short_name, logo_key, primary_color, primary_foreground_color (hex checks), show_powered_by | SELECT |
| `tenant_modules` | `(tenant_id, module_key)` | enabled (default false), limits jsonb, enabled_by, enabled_at | SELECT |
| `branches` (sample school table) | `(tenant_id, id)` | name, address, is_main (one main per school: partial unique index). `tenant_id` defaults from the context | SELECT, INSERT, UPDATE (no DELETE) |
| `audit_log` | `(tenant_id, id)` | at, actor_user_id NOT NULL, action, table_name, row_id, before/after jsonb, ip (from `app.client_ip`), reason (from `app.reason`, not set yet) | **INSERT only** |

Functions (default privileges are revoked from PUBLIC first; every function pins `search_path`):
- `uuidv7()`: Postgres 16 has no built-in one. EXECUTE granted to fss_app (column defaults run as the inserting role).
- `audit_stamp()`: BEFORE INSERT/UPDATE/DELETE. It raises `insufficient_privilege` if `app.user_id` is missing or empty, so every write (DELETE included) needs a user (R3.1). It always overwrites `created_*` / `updated_*`, so spoofed values are ignored.
- `audit_log_row(key)`: AFTER INSERT/UPDATE/DELETE. It writes before/after jsonb and runs as the writing role, so RLS WITH CHECK on `audit_log` applies.
- `resolve_tenant(host) → (tenant_id, status)`: SECURITY DEFINER, owned by fss_owner, EXECUTE for fss_app only.
- Neither fss_app nor PUBLIC can execute the trigger functions.

Audit triggers: the stamp trigger is on all five data tables. The `audit_log` trigger is on all five too (`tenants` keyed on `id`).

### Policies
- Every table above: ENABLE + **FORCE** RLS, plus a policy `tenant_isolation` with USING and WITH CHECK `<key> = nullif(current_setting('app.tenant_id', true), '')::uuid`. The key is `id` on `tenants` and `tenant_id` everywhere else.
- `tenants` and `tenant_domains` have one extra policy: `owner_resolve FOR SELECT TO fss_owner USING (true)`. This lets the SECURITY DEFINER resolver read routing rows before any tenant is set. FORCE still binds the owner for writes and for every other table.

### Tenant-resolution design
1. Host comes from the `Host` header: lowercased, port and trailing dot stripped. In **dev mode only**, `X-Tenant: <slug>` overrides it and maps to `<slug>.localhost`.
2. The dependency `tenant_db` (`Depends(..., scope="function")`) opens one transaction and does three things:
   - calls `resolve_tenant(host)`: no row → **404** `school not found`; `suspended` → **403** `school suspended`;
   - runs `set_config('app.tenant_id' / 'app.user_id' / 'app.client_ip', …, true)`, which is transaction-local and never session-level;
   - yields the session.
3. `scope="function"` makes the commit happen **before** the response is sent. A failed commit therefore becomes a 500, never a silent loss after a 2xx.
4. Endpoints never filter by tenant; RLS does it.
5. `app.user_id` is empty until auth (M1), so the DB rejects writes. In dev mode it is a fixed dev user. `POST /branches` returns 401 when there is no user.
6. Why it's safe with PgBouncer transaction mode: every setting is transaction-local. The `nullif` guard handles the `''` value a reused connection holds after a local set (`''::uuid` would raise instead of hiding rows).

### Differences from DB-ARCHITECTURE.md / the handoff (I followed DB-ARCHITECTURE)
- **`audit_log`: fss_app has INSERT only**, as R3.3 and §6.7 say. The handoff allowed "plus SELECT if needed"; nothing needs it yet. A History tab will need an RLS-scoped SELECT later: **owner decision**.
- The policy adds the `nullif(…, '')` guard to §3's `current_setting('app.tenant_id', true)::uuid`. Without it, a reused pooled connection makes the query error instead of returning zero rows. Still fail-closed, but the guard matches the "zero rows" rule.
- `tenants.db_route` is included (§5), although the handoff didn't list it.
- `tenant_branding` uses `short_name` (web mock) where the handoff said `name`. `logo_key` holds the mock path, and the API returns it as `logo_url` until object storage exists.
- `tenant_domains` has `id` with PK `(tenant_id, id)` and a global UNIQUE(host).
- `audit_log` naming: `table_name`/`row_id` instead of `entity`/`entity_id`. It has no `actor_role` column yet (no roles until M1; additive later). It is **not partitioned** yet (§6.6 says monthly partitions).
- `/api/v1/tenant` returns **only enabled** modules (handoff wording; the mock lists disabled ones too). Shape otherwise matches `TenantContext` in `apps/web/mocks/tenants.ts`, with `branding: null` if a school has none.

### How to run
```
# shell env (no .env): POSTGRES_PASSWORD, FSS_OWNER_PASSWORD, FSS_APP_PASSWORD,
# DATABASE_URL (fss_app @127.0.0.1:6432), MIGRATION_DATABASE_URL (fss_owner @127.0.0.1:5433)
make dev && make migrate && make seed
curl -H "Host: al-noor.localhost" http://127.0.0.1:8000/api/v1/tenant
curl -H "Host: city-grammar.localhost" http://127.0.0.1:8000/api/v1/branches
curl -H "X-Tenant: al-noor" http://127.0.0.1:8000/api/v1/branches      # dev mode only
curl -H "Host: al-noor.localhost" -H "Content-Type: application/json" -d '{"name":"X"}' http://127.0.0.1:8000/api/v1/branches
make test && make lint && make down
```
Tests need both URLs: `MIGRATION_DATABASE_URL` is used only to create and delete throwaway schools (`test-<hex>.localhost`). CI already sets both.

### Verified results (2026-12-22)
- `make dev` healthy (the api image was rebuilt). `make migrate`: `0001 -> 0002`. Later `alembic downgrade 0001` + `upgrade head` again, because I changed the audit_log grant in the uncommitted migration. That **dropped and re-seeded the dev data in `fss-lms_pgdata`**; the volume itself was not removed.
- `make seed`, run twice: idempotent.
- `make test`: **api 28 passed**, web 43/43. `make lint`: clean (ruff, format, mypy strict on 21 files, eslint, tsc).
- curl results:
  - al-noor → its tenant/branding/3 enabled modules/2 branches; city-grammar → its own. No cross-over.
  - `evil.localhost` → 404.
  - `X-Tenant: city-grammar` (dev) → city-grammar.
  - POST on al-noor → 201 with an uuidv7 id; the new branch does not appear for city-grammar.
- Grants as listed in `information_schema`: audit_log INSERT; branches INSERT,SELECT,UPDATE; tenant_branding / tenant_modules / tenants SELECT; nothing else.
- Mutation check: running `ALTER TABLE branches NO FORCE ROW LEVEL SECURITY` makes `test_every_tenant_table_has_forced_rls` **fail**. Restored and passing.
- CI path: throwaway Postgres 16.16 on **tmpfs** (no volume), no PgBouncer. Roles script → migrate → **28 passed** → `downgrade 0001` → `upgrade head` OK → container stopped. This run used the earlier audit_log SELECT+INSERT grant; the final grant was verified on the dev DB.
- `/health/db` with Postgres stopped behind a live PgBouncer: 503 in **5.5 s** (it used to hang over 60 s). It recovers to 200 about 20 s after Postgres restarts, because of PgBouncer's retry delay. No more "no such user: postgres" lines in the PgBouncer log.
- `make down` done; only omni-*/covis-* containers are running; `fss-lms_pgdata` is kept.

### Leak / isolation tests (all run in CI's `make test-api`)
DB level, as fss_app:
- no context or empty context → 0 rows in every app-readable table;
- A sees only A in tenants, branding, modules and branches;
- A's UPDATE of B's rows affects 0 rows;
- INSERT with B's tenant_id, or moving a row to B → RLS violation;
- `tenant_id` default lands in A; INSERT without a context fails;
- DELETE branches, writes to control tables, and SELECT on tenant_domains → permission denied;
- **same connection, A then B then no context**: no leak, setting reads `''`, 0 rows;
- write without a user → rejected;
- audit stamps can't be spoofed; audit_log gets INSERT and UPDATE rows with before/after and the actor, invisible under B;
- audit_log SELECT/UPDATE/DELETE/TRUNCATE → permission denied;
- resolver: case-insensitive, unknown host → no row;
- **catalog test**: every table with `tenant_id` (plus `tenants`) has ENABLE + FORCE, a `tenant_isolation` policy using app.tenant_id, and any other policy only `TO fss_owner`;
- no function is executable by PUBLIC; all pin `search_path`; the only SECURITY DEFINER is `resolve_tenant`; fss_app can execute exactly `uuidv7` and `resolve_tenant`;
- fss_app owns no DB, table, function or schema.

API level:
- Host (any case, with port) → its school;
- branches isolated per host; unknown host (and the bare IP) → 404; suspended → 403 on both endpoints;
- X-Tenant ignored unless dev mode;
- POST without a user → 401; POST ignores a `tenant_id` in the body, lands in A, is invisible to B, and is audited with the dev user and IP;
- validation → 422.

### Notes for fss-security (please look closely)
- `owner_resolve` policies: fss_owner can SELECT all rows of `tenants`/`tenant_domains` without a context. This is needed for the SECURITY DEFINER resolver. The resolver returns only `(id, status)` for one exact host. fss_app has **no** grant on `tenant_domains`.
- `resolve_tenant` is callable before any tenant is set, so fss_app can probe whether a host exists and whether it is suspended. That is the same information the 404/403 already gives.
- `DEV_MODE=true` is set only in the dev compose file; the default is false. In dev mode, X-Tenant switches schools and every request acts as the fixed dev user. **It must never be on outside local.**
- `app.client_ip` is the direct peer (no X-Forwarded-For trust yet), checked with `ipaddress` before it is cast to `inet` in the trigger.
- The seed and the test fixtures write as fss_owner with a tenant context; FORCE RLS applies to them too.
- Trigger functions are SECURITY INVOKER. EXECUTE is not checked at trigger fire time, so no grant is needed.
- A future table that forgets `tenant_table()` fails the catalog test. A table that leaves out the `tenant_id` column altogether would not be caught. That needs review discipline: control-plane tables without tenant_id should be listed explicitly when they arrive.

### Known gaps
- No auth: `app.user_id` comes from the dev user (dev mode) or is empty (writes rejected). Real users, JWTs, the tenant-match check (§2.4) and permissions come in M1.
- No in-memory/Redis cache for host resolution (§2.1): one function call per request.
- `audit_log` is not partitioned, has no `actor_role`, and `reason` is never set yet.
- No `fss_platform` role or super-admin writes: control tables are writable only by the owner (migrations/seed).
- The module flag guard is the next slice. `/api/v1/tenant` is public (pre-login) by design.
- The same-server-connection test is literal in CI (direct Postgres). Locally through PgBouncer it proves the same client connection only.
- No OpenAPI client regeneration (`make gen-client` comes in slice 4).
- The dev DB now has an extra "Curl Campus" branch for al-noor from my curl POST (dev data only; fss_app can't delete it).

### Fix 2026-12-22 (security findings)
_fss-backend. These are surgical changes inside the still-uncommitted 0002 migration, the app and the tests._

- **T1 (auth): NOT fixed, deferred to M1. Must be done before any non-local deploy.** Every school-data endpoint built on `CurrentTenantDB` (today `GET/POST /api/v1/branches`) can be called without authentication. Host picks the school; it is not an access check. In M1:
  - the default tenant dependency must require an authenticated user whose JWT tenant equals the resolved tenant (401/403 otherwise);
  - "public" must be an explicit opt-in, used only by `/api/v1/tenant`;
  - a test must list every route and fail if a non-allowlisted route works without auth.
- **T2: catalog tests extended** (`tests/test_tenant_isolation.py`). They now fail when:
  - (a) fss_app has any table or column privilege on a relation that has no `tenant_id` and is not in `NO_TENANT_ID_ALLOWED = {"tenants"}`. Every relation fss_app can touch must also be a plain table with FORCE RLS and `tenant_isolation`.
  - (b) **any** view or materialized view exists in `public` (`test_no_views_in_public`).
  - (c) a table has a policy other than `tenant_isolation`. The only exception is `owner_resolve` as `FOR SELECT TO fss_owner`, and only on `OWNER_RESOLVE_TABLES = {"tenants", "tenant_domains"}`. `tenant_isolation` itself must apply to ALL commands and PUBLIC.
  - (d) a unique index or constraint on a `tenant_id` table doesn't start with `tenant_id` (`test_unique_keys_start_with_tenant_id`). The only allowed exception is `GLOBAL_UNIQUE_ALLOWED = {"tenant_domains_host_key"}`, because one host routes to one school.
  - Changing any of these allow-lists needs a security review.
- **T3: audit rows can't be forged.**
  - `audit_log_row()` is now `SECURITY DEFINER`, owned by fss_owner, with `search_path = pg_catalog`. FORCE RLS still binds the owner, so WITH CHECK keeps rows in the current school.
  - fss_app has **no** privilege on `audit_log` (INSERT removed).
  - Tests: a direct INSERT, SELECT, UPDATE, DELETE or TRUNCATE as fss_app → permission denied. `test_audit_columns_and_log` shows rows still appear through the trigger.
  - The function test now allows exactly two SECURITY DEFINER functions, `resolve_tenant` and `audit_log_row`, and both must be owned by fss_owner.
  - Residual: the actor still comes from `app.user_id`, which fss_app sets, so an SQL injection could set a fake actor (same root cause as T5).
- **T4: dev mode refused outside local.**
  - New setting `APP_ENV`, default **`production`**.
  - `Settings.check_safe_to_start()` runs in the lifespan and raises `RuntimeError("DEV_MODE is only allowed with APP_ENV=local; refusing to start")`. I used this instead of a pydantic validator because a validator's error would echo the raw input, including `DATABASE_URL`.
  - Startup logs one WARNING when dev mode is on. Compose sets `APP_ENV: local` next to `DEV_MODE: "true"`.
  - Tests in `tests/test_guards.py`: refused for production, staging, test and empty; allowed for local; the app lifespan itself refuses to start.
- **T5: static guard** in `tests/test_guards.py`:
  - it fails if `set_config(` or `SET [LOCAL|SESSION] app.` appears in any file under `apps/api/app` other than `core/tenancy.py`;
  - it fails if ruff `S`/S608 is no longer selected, if S608 is ignored, if `app/` has per-file ignores, or if `app/` contains any `S608` noqa.
  - ruff S608 stays on. The catalog SQL in the tests was rewritten without f-strings, so the tests need no noqa either.
- **T6: pre-login `/api/v1/tenant` trimmed.** It now returns only:
  ```json
  {"name", "short_name", "logo_url", "primary_color", "primary_foreground_color", "show_powered_by", "modules": ["<enabled keys>"]}
  ```
  - No status, limits or ids.
  - `short_name` falls back to `name`; colours are null if a school has no branding row.
  - **Frontend:** this no longer matches `TenantContext` in `apps/web/mocks/tenants.ts`. Map it when wiring.
- Not changed: T7 (CONNECT on the `postgres` DB) and T8 (composite-FK docstring / PII in `audit_log` later) are info level and left for later.

**Re-verified (2026-12-22)**
- `make dev` OK. Startup log shows the DEV_MODE warning.
- On the dev DB, `alembic downgrade 0001` then `make migrate`, then `make seed`. This dropped and re-seeded the dev data; the volume was kept.
- `make test`: **api 38 passed**, web 43/43. `make lint`: clean.
- curl:
  - `Host: al-noor.localhost` `/api/v1/tenant` → `{"name":"Al-Noor Public School","short_name":"Al-Noor","logo_url":"/mock/logos/al-noor.svg","primary_color":"#15803d","primary_foreground_color":"#ffffff","show_powered_by":true,"modules":["attendance","fees","students"]}`;
  - city-grammar → its own branding and `["announcements","attendance","students"]`;
  - `/api/v1/branches` → each school's own two branches only.
- fss_app grants are now only: branches INSERT, SELECT, UPDATE; tenant_branding, tenant_modules and tenants SELECT.
- Mutation checks on the dev DB, as the owner. Each one makes its guard fail, and all pass again after reverting:
  - table without `tenant_id` granted to fss_app → (a) fails;
  - `CREATE VIEW` → (b) fails;
  - extra `TO fss_owner USING (true)` policy on branches → (c) fails, and the cross-tenant update test fails too (the leak is real);
  - unique index on `branches(id)` → (d) fails;
  - `GRANT INSERT ON audit_log TO fss_app` → the append-only test fails;
  - a `set_config(` line appended to `app/api_v1.py` → the static guard fails (line removed again).
- CI path: throwaway Postgres 16.16 on tmpfs with no PgBouncer: roles script → `make lint-api` → `make migrate` → **38 passed** → downgrade/upgrade OK → container stopped.
- `make down` done. Only omni-*/covis-* containers are running; `fss-lms_pgdata` is kept.

## Security

_fss-security, 2026-12-22_

### Scope and method
Reviewed the uncommitted diff: `migrations/helpers.py`, `migrations/versions/0002_tenancy.py`, `app/core/{tenancy,config,db}.py`, `app/api_v1.py`, `app/main.py`, `app/health.py`, `scripts/seed_dev.py`, the tests, `Makefile` and compose. I started **only** the dev Postgres container (`fss-lms_pgdata` was already migrated and seeded) and probed it with `psql` as `SET ROLE fss_app`. Then I ran `docker compose down`. The volume is kept, no other containers were touched, and the API test suite was not re-run by me.

### Slice 1 must-dos: status
| # | Requirement | Status |
|---|---|---|
| 1 | Transaction-local context only, plus a same-connection test | Met. `tenancy.py:73-84` uses `set_config(..., true)`. Test at `test_tenant_isolation.py:123-141`. |
| 2 | Missing or empty context gives no rows | Met. `helpers.py:30` uses `nullif(...,'')::uuid`. Probe: no context gives 0 branches. |
| 3 | ENABLE + FORCE on every tenant table | Met on all six tables. The catalog test enforces it. |
| 4 | `audit_log` INSERT only for fss_app | Met (`0002:188`). Probe: SELECT, UPDATE, DELETE and TRUNCATE are denied. |
| 5 | Default EXECUTE revoked from PUBLIC before the first function | Met (`0002:113-115`). Test at `:280-301`. |
| 6 | Role test checks that fss_app owns no tables | Met. It also checks functions and schemas. |
| S3 | `DATABASE_URL` as SecretStr, engine built at startup | Fixed. |
| S1, S2, S4 | SHA-pinned actions, `persist-credentials: false`, narrow Makefile export | Still open (low). Must be done before CI gets secrets. |

### Verified OK (evidence)
- **Policies**: USING and WITH CHECK are the same `nullif` expression, and there is no `TO` clause, so they apply to the owner too. With FORCE on, the seed and fixtures (run as owner) are also tenant-scoped.
- **Moving a row to another school is blocked**: the test covers `UPDATE ... SET tenant_id`. RLS WITH CHECK runs before unique checks, so an INSERT into another school can't be used as a unique-key oracle.
- **Grants** (probe, `information_schema`): audit_log INSERT; branches SELECT, INSERT, UPDATE; tenants, branding and modules SELECT; nothing else and nothing to PUBLIC.
- **fss_app cannot create objects**: TEMP is denied, `CREATE TABLE`/`CREATE VIEW` in public are denied, and so it cannot plant a `pg_temp` object to hijack the SECURITY DEFINER function's lookup.
- **`resolve_tenant`** (`0002:256-267`):
  - It is SECURITY DEFINER with `search_path = pg_catalog` and schema-qualified tables. It is never inlined.
  - It matches the exact host with `=`, so wildcards don't work (`resolve_tenant('%')` returns 0 rows). It returns only `(id, status)`.
  - fss_app has no grant on `tenant_domains`, so it cannot list hosts.
  - The `owner_resolve` policy is `TO fss_owner`, and fss_app is not a member of fss_owner, so it widens nothing for fss_app.
  - Probing a host's existence or status reveals no more than the HTTP 404/403 already does.
- **Audit**:
  - `audit_stamp` overwrites `created_*` and `updated_*` (the spoofing test passes).
  - It rejects INSERT, UPDATE and DELETE without `app.user_id`.
  - fss_app cannot call the trigger functions directly (probe: permission denied).
- **tenancy.py**:
  - The 404/403 are raised inside `session.begin()`, so the transaction rolls back.
  - With `scope="function"`, the commit happens before the response is sent.
  - The host and slug go in as bind parameters (no injection).
  - X-Forwarded-* headers are not trusted.
  - `dev_mode` comes only from the environment (default False). No request can turn it on.
  - X-Tenant can only reach hosts ending in `.localhost`.
- **Seed and Makefile**: no secrets. The seed reads `MIGRATION_DATABASE_URL` from the environment and holds only fixed demo UUIDs.
- **Tests**: they cover cross-tenant read, update and insert, moving a row to another school, missing or empty context, same-connection reuse (A, then B, then none), DELETE denied, control-table writes denied, writes without a user rejected, audit spoofing, append-only audit_log, the catalog check and function privileges. All of these go through the API as well where relevant.

### Findings
No critical or high findings.

| # | Sev | Where | Scenario | Fix | Owner |
|---|---|---|---|---|---|
| T1 | medium | `apps/api/app/api_v1.py:94-104` (`GET /branches`), `app/core/tenancy.py:55-90` | School-data endpoints have **no authentication**. Anyone on the internet can send `Host: <any-school>` and read that school's branches. RLS works as designed: Host only picks the school, it is not an access check. This is harmless for local dev, but it must never be deployed like this. Every later school-data endpoint built on `CurrentTenantDB` will have the same gap unless auth is the default. | In M1, make the default tenant dependency **require** an authenticated user whose JWT tenant matches the resolved tenant (§2.4), and return 401/403 otherwise. Make "public" an explicit opt-in that only `/api/v1/tenant` uses. Add a test that lists every route and fails if a non-allowlisted route works without auth. **Must be done before any non-local deploy.** | fss-backend (M1) |
| T2 | medium | `tests/test_tenant_isolation.py:243-277` | The catalog test only checks tables that **have** `tenant_id`. It misses: (a) a future table with school data but no `tenant_id` column that is granted to fss_app; (b) a view or materialized view. A view runs as its owner, so a view over `tenants`/`tenant_domains` would use `owner_resolve` and expose every school; (c) an extra `TO fss_owner USING (true)` policy added to a school-data table such as branches. The test allows that, and it would make the seed, fixtures or scripts read across schools; (d) a UNIQUE index on a school table that doesn't start with `tenant_id`, which would be a cross-school existence oracle and break the "never de-duplicate across schools" rule. | Extend the test: (a) every relation fss_app has **any** privilege on must have FORCE RLS and `tenant_isolation`, or be in an explicit allowlist (currently empty); (b) fss_app may have no grants on views or matviews, and every view must have `security_invoker=true`; (c) non-`tenant_isolation` policies are allowed only on `{tenants, tenant_domains}`, and only `FOR SELECT TO fss_owner`; (d) every unique index on a `tenant_id` table must have `tenant_id` as its first column. Cheap. Do it in this slice or the next one, before more tables arrive. | fss-backend |
| T3 | low | `migrations/versions/0002_tenancy.py:188` | **Verified by probe**: fss_app can `INSERT INTO audit_log` directly with any `actor_user_id`, `action` and `table_name` (for its own school only, because of WITH CHECK). A bug or SQL injection in the app could plant fake history ("user X deleted fee Y") and blame another user. That undermines R3 non-repudiation, which matters once fees exist. | Make `audit_log_row()` SECURITY DEFINER, owned by fss_owner, with `search_path` pinned. FORCE RLS still applies to the owner, so the tenant check stays. Then `REVOKE INSERT ON audit_log FROM fss_app`, and update the function-privilege test, which currently allows only `resolve_tenant` as definer. | fss-backend |
| T4 | low | `apps/api/app/core/tenancy.py:36-39,71`, `infra/docker-compose.yml:63` | If `DEV_MODE=true` ever reaches a deployed environment (copied compose file or env var), every anonymous request writes as the fixed dev user, and X-Tenant switches between any `.localhost` schools. Only the environment controls it today, which is good. | Refuse to start when `dev_mode` is on and an `APP_ENV` (or similar) is not `local`. Optionally also accept X-Tenant only from loopback peers. Log one clear WARNING at startup when dev mode is on. | fss-backend |
| T5 | low (accepted design) | `migrations/helpers.py:30` (GUC model) | **Verified by probe**: any SQL that fss_app runs can `set_config('app.tenant_id', <B>, true)` in the middle of a transaction and read school B. A `set_config(..., false)` stays on the server connection, and with PgBouncer transaction pooling the next school's request gets it. So **one SQL injection = all schools**. That is how GUC-based RLS works (DB-ARCHITECTURE §3); RLS doesn't protect against SQLi. | Keep ruff `S608` on and never `noqa` it in `app/`. Allow only bound `text()` and ORM queries. Add a small static test that fails if `app/` contains `set_config(` other than in `core/tenancy.py`, or any `SET app.` / `SET SESSION`. Later, consider adding `RESET ALL`/`DISCARD ALL` to PgBouncer's `server_reset_query_always` as defence in depth. | fss-backend |
| T6 | low | `apps/api/app/api_v1.py:64-90` | The public, pre-login `/api/v1/tenant` returns `status` (e.g. `trial`) and module `limits` (e.g. `students_cap`) to anyone, which is commercial info. | Return only what the shell needs before login: name, branding and enabled module keys. Move status and limits behind auth. | fss-backend |
| T7 | info | `infra/postgres/init/01-roles.sh` | Probe: fss_app can still CONNECT to the `postgres` maintenance DB (carried over from S7). | Optional: `REVOKE CONNECT ON DATABASE postgres FROM PUBLIC`. | fss-backend |
| T8 | info | `migrations/helpers.py:77-81` | The helper does not enforce composite FKs. Later child tables must use `FOREIGN KEY (tenant_id, x_id) REFERENCES x(tenant_id, id)`, never `(x_id)` alone (R1). `audit_log.before/after` will copy PII such as CNIC and phone once those tables exist. | Mention composite FKs in the helper docstring and review them per slice. When a History view adds an audit_log SELECT, make it RLS-scoped plus permission-checked, and mask PII. | fss-backend (later slices) |

### Verdict: **PASS**
No critical or high findings. Tenant isolation, FORCE RLS, transaction-local context, append-only audit_log and the SECURITY DEFINER resolver all hold under direct probing as fss_app. Before any deploy (M1): **T1** (auth by default). T2 and T3 should be fixed in this slice or the next, before more tables are added. T4 to T6 and the slice-1 carry-overs S1, S2 and S4 are low.

### Recheck 2026-12-22 (T2 to T6)
_fss-security._ I reviewed the updated diff. I started only the dev Postgres container, probed it as `SET ROLE fss_app`, then ran `docker compose down`. The `fss-lms_pgdata` volume is kept and no other containers were touched. Probe transactions were rolled back.

| # | Result | Evidence |
|---|---|---|
| T2 | **Fixed** | `tests/test_tenant_isolation.py:249-357`. (a) Any relation fss_app has table or column privileges on must have `tenant_id` (or be in the `{tenants}` allow-list) and be a plain table with FORCE RLS. (b) Any view or matview in `public` fails. (c) `tenant_isolation` must be `ALL` for PUBLIC; the only other policy allowed is `owner_resolve`, `SELECT TO fss_owner`, and only on `{tenants, tenant_domains}`. Probe of `pg_policy` matches exactly. (d) Unique indexes must start with `tenant_id`. An expression index (`indkey[0]=0`, NULL column) also fails, so it fails closed. The backend's mutation checks show each guard fails when broken. |
| T3 | **Fixed** | `audit_log_row()` is SECURITY DEFINER, owner `fss_owner`, `search_path=pg_catalog`, ACL owner-only. The probe as fss_app showed: direct `INSERT INTO audit_log` was denied; `SELECT audit_log_row()` was denied; `CREATE TRIGGER ... audit_log_row()` on branches was denied; and a real branch insert still produced the audit row through the trigger, in the right school. fss_app now has no grant on `audit_log`. |
| T4 | **Fixed** | `config.py:16,22-26`: `app_env` defaults to `production`, and `check_safe_to_start()` runs first in the lifespan (`main.py:18`), followed by a WARNING when dev mode is on. The error message does not echo settings. Compose sets `APP_ENV: local` next to `DEV_MODE`. Tests cover production, staging, test and empty values, plus the lifespan refusing to start. |
| T5 | **Fixed (guard)** | `tests/test_guards.py:20-48`: fails if `set_config(` or `SET [LOCAL\|SESSION] app.` appears outside `core/tenancy.py`, and fails if S608 is unselected, ignored, per-file-ignored for `app/`, or silenced with `noqa` in `app/`. The design risk is still accepted (one SQL injection could still forge the tenant, actor, IP and reason through the GUCs). |
| T6 | **Fixed** | `/api/v1/tenant` returns only name, short_name, logo, colours, show_powered_by and the enabled module keys. No ids, status or limits. Frontend must map it when wiring (noted by backend). |
| T1 | **Open, deferred to M1** | Accepted for local-only use. It **blocks any non-local deploy** until auth-by-default and the route-auth test exist. |

**SECURITY DEFINER `audit_log_row`: abuse analysis**
- There is no dynamic SQL. The only parameter is `TG_ARGV[0]`, which is fixed when the owner creates the trigger in a migration. fss_app cannot create triggers (it owns no tables and has no TRIGGER privilege).
- All other values come from the real `OLD`/`NEW` row and `TG_OP`/`TG_TABLE_NAME`, written as values. The target is schema-qualified (`public.audit_log`), and `search_path` is pinned, so `pg_temp` or `public` objects cannot hijack it (fss_app also has no CREATE or TEMP).
- `tenant_id` comes from the written row, which already passed the source table's WITH CHECK, and audit_log's own FORCE RLS WITH CHECK binds the definer too. So rows cannot land in another school.
- It can't be called directly (EXECUTE is owner-only, and trigger functions can't be called anyway). It does no reads, so `owner_resolve` doesn't apply to it.
- Escalation path: none found.
- Residual (accepted, same root cause as T5): `actor_user_id`, `ip` and `reason` come from GUCs that fss_app sets. A malformed `app.client_ip` makes the write fail, which is fail-closed and only affects the request's own write (`tenancy.py` validates the IP first).

**Allow-list narrowness**
- `owner_resolve` is SELECT-only, `TO fss_owner`, and limited to the two routing tables. fss_app is not a member of fss_owner, and views are banned, so a view can't reach it. The only owner-run code that reads those tables is `resolve_tenant` (exact-host match, returns only id and status).
- `tenant_domains_host_key` is global by necessity (one host routes to one school). fss_app has no privilege on `tenant_domains`, so it can't be used as an existence oracle through inserts.
- `NO_TENANT_ID_ALLOWED={tenants}` is RLS-keyed on `id`.
- All three are narrow.

**Info (no action needed now)**
- I1: the catalog test checks only that the `tenant_isolation` expressions *mention* `app.tenant_id`. A policy like `USING (true OR ...)` would pass. Consider asserting that `qual` and `with_check` equal the canonical expression (from `helpers.CURRENT_TENANT`, as normalised by `pg_get_expr`). The key column check can stay per table.
- I2: `GLOBAL_UNIQUE_ALLOWED` matches on index name only. Binding it to the `(table, index)` pair would be slightly stricter.
- T7 and T8 are still info (unchanged).

### Recheck verdict: **PASS**
T2 to T6 are fixed and verified. No critical or high findings. T1 remains a must-fix before any non-local deploy (M1). Slice-1 low items S1, S2 and S4 are still open.

## QA
_fss-qa, 2026-12-22_

**Setup:** Git Bash, make called by its full winget path, no `.env` (dev values exported in the shell). I did not touch the other containers (omni-*, covis-*).

**1. As a new developer**
| Step | Result |
|---|---|
| `make dev` | 4 containers healthy |
| `make migrate` | exit 0 (already at head) |
| `make seed` twice | both print "seeded al-noor / seeded city-grammar"; still 2 schools and 2 branches each (idempotent) |
| `make test` | api **38 passed** (49 after my additions); web **43/43** |
| `make lint` | ruff clean, format clean, mypy "no issues found in 23 source files", eslint and tsc clean |

**2. Multi-school API checks** (curl against the dev stack, `DEV_MODE` on in compose)
| Check | Result |
|---|---|
| `Host: al-noor.localhost` vs `city-grammar.localhost` on `/api/v1/tenant` and `/api/v1/branches` | each gets only its own name, colours, modules (al-noor: attendance/fees/students; city-grammar: announcements/attendance/students) and branches; every `tenant_id` matches |
| POST `/branches` on al-noor (also with `"tenant_id": <city-grammar>` in the body) | 201, lands in **al-noor** (the body `tenant_id` is ignored); not visible on city-grammar |
| Same name in both schools | "Main Campus" is already seeded in both. I posted "Junior Section" (a city-grammar name) to al-noor twice: both 201. al-noor lists 2 × "Junior Section" and city-grammar its own 1. Names are not unique even within a school |
| Unknown host | `evil.localhost`, `localhost`, `127.0.0.1`, `al-noor` (no domain), no Host → **404** `{"detail":"school not found"}` |
| Suspended | city-grammar set to `suspended` as fss_owner in psql (with a context and user, so it was audited) → `/tenant`, `GET` and `POST /branches` all **403** `school suspended`; al-noor still 200. Restored to `trial` → 200. audit_log has both UPDATE rows (before/after status, my QA actor) |
| `DEV_MODE` off | Ran the API on the host (port 8011) with no `DEV_MODE`/`APP_ENV`: `X-Tenant: city-grammar` + `Host: al-noor.localhost` → al-noor (header ignored); `Host: 127.0.0.1` + X-Tenant → 404; POST → **401** `authentication required`. `DEV_MODE=true` without `APP_ENV=local` → lifespan refuses: `RuntimeError: DEV_MODE is only allowed with APP_ENV=local`. Server stopped |
| Malformed Host | `AL-NOOR.LOCALHOST`, trailing dot, `:8000`, `:abc`, `.:99` → al-noor (normalised). `%`, `_l-noor.localhost`, `' OR 1=1 --`, `…'; DROP TABLE branches;--`, `[::1]`, `[::1]:8000`, `:`, `.`, two hosts with a space, a 5000-char host, a UTF-8 host and an empty Host → all **404** with the same generic body. No 500, and no traceback or error line in the API log |
| X-Tenant (dev mode) malformed | upper case/spaces → normalised; `evil`, SQL-ish, `city-grammar.localhost`, 5000 chars → 404 |
| `/tenant` shape | exactly `name, short_name, logo_url, primary_color, primary_foreground_color, show_powered_by, modules`: no status, limits or ids |

**3. Audit after a POST** (read as fss_owner inside a tenant context): each new branch has an `audit_log` INSERT row with `tenant_id` = al-noor, `actor_user_id` = the dev user `…d001`, `table_name` = branches, the right `row_id`, `ip` = 172.24.0.1 (Docker gateway peer) and `after.tenant_id` = al-noor. Under the city-grammar context those rows are invisible (0). The seeded city-grammar branches have `created_by`/`updated_by` = the dev user.

**4. Web:** `make e2e` **89/89 passed**.

**5. `make down`:** containers and network removed, `fss-lms_pgdata` kept. No FSS containers or servers are left (ports 3100/8000/8011/5433/6432 free).

**Tests added** (gaps: malformed Host and same-name branches had no tests): `apps/api/tests/test_api_hosts_qa.py`, 11 tests:
- 9 malformed hosts → 404 with the generic body on both endpoints;
- upper case + trailing dot → the same school;
- "Main Campus" POSTed to school A twice and to B once → A lists 2, B lists 1, each with its own ids and only its own `tenant_id`.
After these, `make test-api` gives **49 passed** and `make lint-api` is clean. The throwaway schools are cleaned up: still 2 tenants afterwards.

**Bugs:** none.

**Notes (not blocking)**
- `Host: al-noor.localhost:abc` (an invalid port) still resolves to al-noor, because anything after the last `:` is dropped. Harmless: the host part is exact-matched. A real proxy would reject such a header first.
- The dev DB now has 2 extra "Junior Section" branches for al-noor from my curl checks. They are dev data only; fss_app can't delete rows (by design), and a fresh seed won't remove them. Not worth a fix.
- T1 (no auth on school-data endpoints) is still open by agreement and **blocks any non-local deploy** (M1). S1/S2/S4 (CI hardening) are also still open. `/docs` is public (S8, deploy slice).
- `.env.example` is still missing; the lead or the owner must create it.

**Verdict: READY FOR OWNER**

**How the owner can try it**
1. Make sure your `.env` exists (from the example block in `0b-api-skeleton.md`), then run `make dev`, `make migrate` and `make seed`.
2. In Git Bash, ask for each school's settings:
   - `curl -H "Host: al-noor.localhost" http://127.0.0.1:8000/api/v1/tenant` shows Al-Noor's name, green colour and modules.
   - `curl -H "Host: city-grammar.localhost" http://127.0.0.1:8000/api/v1/tenant` shows City Grammar's, in blue.
3. List branches: `curl -H "Host: al-noor.localhost" http://127.0.0.1:8000/api/v1/branches`. Each school only sees its own.
4. Add a branch to Al-Noor: `curl -H "Host: al-noor.localhost" -H "Content-Type: application/json" -d '{"name":"Test Campus"}' http://127.0.0.1:8000/api/v1/branches`. Then list City Grammar's branches again: the new one is not there.
5. An unknown school gives "school not found": `curl -H "Host: evil.localhost" http://127.0.0.1:8000/api/v1/tenant`.
6. Run `make test` (the leak tests are part of it) and `make down` when done. Your data is kept.
