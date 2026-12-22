# Handoff: Phase 0B slice 3: module registry, per-school module guard, feature flags

- **Milestone:** Phase 0B (backend foundation)
- **Branch:** feature/phase-0b-foundation
- **Feature flag:** n/a (this slice builds the flag system itself)
- **Goal (one line):** Every API module registers itself once; a module that is off for a school is rejected by the API (403) while its data is kept; feature flags move off → pilot → general → retired and are checked per school; both are enforced by one small, reusable guard.
- **Scope (RULES R5.1–R5.2, R9.3–R9.4; DB-ARCHITECTURE for table shapes):**
  - **Module registry** in `app/core/modules.py`: each module (folder under `app/modules/<key>/`) declares `key`, router, and (later) permissions/menu entries; `main.py` mounts routers from the registry. Move the existing branches endpoints into a first real module (e.g. `app/modules/branches/` or keep `branches` as core if DB-ARCHITECTURE says branches are core: follow the doc and note it). No cross-module imports of internals.
  - **Module guard**: a FastAPI dependency `require_module("<key>")` applied at router level by the registry (not by hand per endpoint): reads `tenant_modules` for the current school (already RLS/tenant scoped or via the existing safe path), disabled or missing → 403 with a generic message. Core endpoints (`/health`, `/api/v1/tenant`) are not module-gated.
  - **Feature flags**: control tables `feature_flags (key PK, stage off|pilot|general|retired, description)` and `feature_flag_tenants (flag_key, tenant_id)` per RULES R9 data list; new flags default `off`. Helper `is_enabled(flag_key)` for the current school: off → false, pilot → true only for listed schools, general → true, retired → true (code path is permanent; document). Dependency `require_flag("<key>")`. Decide how `fss_app` reads these without cross-tenant exposure (e.g. `feature_flag_tenants` readable only for the current tenant via RLS, `feature_flags` read-only global; no tenant data in them). Must pass the existing catalog/leak tests (extend the allow-list only with justification in the handoff).
  - Seed: modules per school matching the web mocks (Al-Noor: announcements off; City Grammar: fees off), one sample flag in `off` and one in `pilot` for al-noor.
  - `/api/v1/tenant` keeps returning enabled module keys and adds the enabled feature-flag keys for the school (public, no stages/pilot lists).
  - Tests: disabled module → 403 and data is still there after re-enable; pilot flag true only for the pilot school; switching stage changes the result without restart (no stale cache, or a short documented cache); registry mounts every module once; a module router without the guard fails a test.
  - Writing to modules/flags is **not** exposed to schools; the super-admin API is M1. Changes in this slice happen via seed/migration/psql as `fss_owner` only.
- **Out of scope:** super-admin console API and its role/2FA (M1), plans/limits enforcement beyond storing `limits`, permissions/roles, web wiring, deploy.
- **Status:** backend ☑ · frontend n/a · pwa-mobile n/a · security ☑ · qa ☑ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

## Backend

_fss-backend, 2026-12-22_

### What changed
- **Migration `0003_feature_flags.py`** (revises 0002; 0002 is untouched)
  - `feature_flags`: `key` text PK (format `^[a-z][a-z0-9_]*$`), `stage` off|pilot|general|retired (default **off**), `description`, plus audit columns. The stamp trigger is on; there is **no** `audit_log` trigger, because `audit_log` is per school and the platform audit log comes in M1 (R9.10).
  - `feature_flag_tenants`: `(tenant_id, flag_key)` PK, FK to `tenants` and `feature_flags`. Built with `tenant_table()`: ENABLE+FORCE RLS, `tenant_isolation`, stamp and `audit_log` triggers, **no fss_app grant**.
  - `enabled_feature_flags() RETURNS SETOF text`: SECURITY DEFINER, owner fss_owner, `search_path=pg_catalog`, EXECUTE for fss_app only. It returns general/retired keys plus pilot keys listed for the **current** `app.tenant_id`. With no tenant set, it returns general/retired only.
- **Registry and guard**
  - `app/core/modules.py`: `Module(key, router)`; `require_module(key)`, which returns 403 `{"detail":"module not enabled"}` for a missing or disabled `tenant_modules` row (RLS-scoped read in the request's tenant transaction); `mount_modules(app, modules)`, which mounts each router once at `/api/v1/<key>` with the guard as a **router-level** dependency and raises on a duplicate key.
  - `app/modules/__init__.py`: `REGISTRY`. It lives here rather than in `core/modules.py` to avoid a circular import, since modules import core.
  - `app/main.py`: `mount_modules(app, REGISTRY)`.
- **Modules** `app/modules/{students,attendance,fees,announcements}/__init__.py`. The keys match the web mocks and `tenant_modules`. Each has **one placeholder endpoint**, `GET /api/v1/<key>` → `{"module":"<key>"}`, so the gate is real and can be tried with curl. The real endpoints replace them in M2–M5. Delete these placeholders if you'd rather not have them; the registry tests then need at least one real module.
- **Branches stay core.** DB-ARCHITECTURE §6.1 and R5.1 list branches as core, so `/api/v1/branches` is not module-gated.
- `app/core/flags.py`: `enabled_flags(session)`, `is_enabled(session, key)`, `require_flag(key)` (403 `{"detail":"feature not enabled"}`). **No cache**: a stage change applies to the next request.
- `GET /api/v1/tenant` adds `"feature_flags": [<keys on for this school>]`. It shows no stages and no pilot lists.
- Seed (`make seed`, idempotent): modules as before (Al-Noor: announcements off; City Grammar: fees off). Flags `attendance_qr` (off) and `dashboard_v2` (pilot, al-noor only).
- Tests:
  - new `tests/test_modules_flags.py` (11 tests);
  - `conftest._drop_school` also deletes `feature_flag_tenants`;
  - the function-privilege test now also allows `enabled_feature_flags` as SECURITY DEFINER (owned by fss_owner) and executable by fss_app.

### Design decisions
- **How fss_app reads flags without cross-tenant exposure:** it has **no** privilege on `feature_flags` or `feature_flag_tenants`. The only path is `enabled_feature_flags()`, which returns flag keys (global names, no school data) for the current school. Inside it, FORCE RLS on `feature_flag_tenants` still binds the owner, and the query also filters on `app.tenant_id` explicitly. School B can never learn that school A is a pilot.
- **No catalog allow-list changes.**
  - `feature_flags` has no `tenant_id` and no fss_app access, so the guards don't require RLS on it. It holds no school data.
  - `feature_flag_tenants` is a normal school table, so it gets the full pattern.
  - The unique key `(tenant_id, flag_key)` starts with `tenant_id`.
- **Writes** to modules and flags are not exposed through the API. In this slice they happen only via seed, migration, or psql as fss_owner (set `app.user_id` for the stamp trigger). The super-admin API comes in M1.
- **Retired = on for everyone** (the code path is permanent; remove the flag from code later).
- **FastAPI 0.168 change:** `app.routes` now holds lazy `_IncludedRouter` entries, so the route tests walk `fastapi.routing.iter_route_contexts(app.routes)`, the same helper FastAPI's OpenAPI uses.

### Verified (2026-12-22)
- `make dev` OK; `make migrate` 0002 → 0003; `make seed` ran twice (idempotent).
- `make test`: **api 59 passed**, web 43/43. `make lint`: clean (mypy strict on 31 files).
- curl per school:

| Host | `/api/v1/tenant` modules / feature_flags | students | attendance | fees | announcements |
|---|---|---|---|---|---|
| al-noor.localhost | `["attendance","fees","students"]` / `["dashboard_v2"]` | 200 | 200 | 200 | **403** |
| city-grammar.localhost | `["announcements","attendance","students"]` / `[]` | 200 | 200 | **403** | 200 |

- Live switch: as fss_owner I set `dashboard_v2` to `general`, and city-grammar's `/tenant` showed `["dashboard_v2"]` on the next request. Back to `pilot`, it showed `[]`. No restart.
- fss_app grants are unchanged: branches INSERT,SELECT,UPDATE; tenants, tenant_branding, tenant_modules SELECT. Nothing on the flag tables.
- On the dev DB, `alembic downgrade 0002` → `upgrade head` → re-seed: OK.
- CI path: throwaway Postgres 16.16 on **tmpfs** with no PgBouncer: roles script, `make lint-api`, `make migrate` (3 upgrades), **59 passed**, then `downgrade base` (3) and `upgrade head` (3), then the container was stopped.
- `make down` done. Only omni-*/covis-* are running; `fss-lms_pgdata` is kept.

### What the tests cover (`tests/test_modules_flags.py`)
- Every `/api/v1` route outside core (`/tenant`, `/branches`) carries exactly the guard for its own prefix key.
- The checker flags a router included without the registry (rogue router test).
- Every registry module is mounted, no `(path, method)` is mounted twice, and a duplicate key raises.
- Modules never import another module's package (AST check).
- Module off:
  - 403 for that school only, while the other school stays 200 and core `/branches` stays 200;
  - the `tenant_modules` row (with its limits) and the branches are still there;
  - re-enabling gives 200 with no restart.
- A missing `tenant_modules` row → 403.
- An unknown host → 404 and a suspended school → 403 before the module guard runs.
- Flags: walking off → pilot(A) → general → retired → off gives the expected result for A and B on each request.
- `require_flag` on a test router: 200 for the pilot school, 403 for the other.
- fss_app gets permission denied on both flag tables. `enabled_feature_flags()` shows A's pilot only to A, and not to B or to no-tenant.

### Notes for fss-security
- Third SECURITY DEFINER function: `enabled_feature_flags()`. It is SQL, has no parameters, `search_path` is pinned, and the tables are schema-qualified. It reads `feature_flags` (global, no school data) and `feature_flag_tenants` under FORCE RLS plus an explicit `app.tenant_id` filter. It returns only keys.
- `/api/v1/tenant` is still public before login. It now also lists enabled flag keys. Flag names are product feature names, not school data, but a pilot school's key list shows it is in a pilot. Only that school sees its own list.
- Module guard: a missing row and a disabled row give the same 403. The message is generic (it doesn't say whether the module exists or the plan).
- T1 (no auth on school endpoints) still applies to the four placeholder module endpoints and to branches. **It must be fixed in M1 before any non-local deploy.** The module guard is not an access check.
- Flag changes by fss_owner are stamped (who and when) but not written to `audit_log`: the platform audit log comes in M1. `feature_flag_tenants` changes **are** written to the school's `audit_log`.

### Known gaps
- No super-admin API to toggle modules or flags (M1). Changes are psql/seed only.
- No caching (by design for now). That is one extra query per gated request for modules, and one per `require_flag`/`/tenant` for flags.
- `tenant_modules.module_key` has no FK or check against the registry, because the registry lives in code. A typo in seed/psql simply means "off".
- Limits (`students_cap` etc.) are stored but not enforced (out of scope).
- The placeholder module endpoints are temporary (see above).

## Security

_fss-security, 2026-12-22_

### Scope and method
Reviewed the uncommitted diff: `migrations/versions/0003_feature_flags.py`, `app/core/modules.py`, `app/core/flags.py`, `app/modules/**`, and the changes to `main.py`, `api_v1.py`, the seed and the tests.

Probes:
1. **DB**: started only the dev Postgres container (already at 0003 and seeded), ran `psql` as `SET ROLE fss_app`, then `docker compose down`. The `fss-lms_pgdata` volume is kept and no other containers were touched.
2. **Routing**: ran the app in-process with an unreachable `DATABASE_URL` and sent bypass variants. Any request that reaches the guard would need the DB, so a response that comes back without it shows the guard never ran.

### Verified OK (evidence)
- **`enabled_feature_flags()`**: owner `fss_owner`, SECURITY DEFINER, STABLE, `search_path=pg_catalog`, ACL owner + fss_app only. Plain SQL, no parameters, no dynamic SQL, schema-qualified tables.
  - Probe as fss_app: no tenant → `{}` (dashboard_v2 is pilot, so general/retired only, of which there are none). A → `{dashboard_v2}`. B → `{}`. So **B cannot learn A's pilot membership**.
  - A garbage `app.tenant_id` raises an error (fail-closed); it never returns everything.
  - Defence in depth: `feature_flag_tenants` is FORCE RLS and the definer is bound by `tenant_isolation`, on top of the explicit `app.tenant_id` filter.
  - It returns only flag keys, no stages and no school lists.
- **Flag tables**:
  - `feature_flags`: no RLS needed (global product catalogue, no school data). `relacl` is empty, so fss_app gets permission denied.
  - `feature_flag_tenants`: ENABLE + FORCE, the canonical `tenant_isolation` policy only, PK `(tenant_id, flag_key)`, stamp and audit triggers, no fss_app grant (probe: permission denied).
  - Catalog guard (a) will fail if anyone later grants fss_app access to `feature_flags`, because it has no tenant_id and isn't allow-listed. No allow-list was widened.
- **Module guard** (`core/modules.py:120-130`): one `include_router` per registry module with a router-level `Depends(require_module(key))`, so the guard covers every route in that router and any sub-router included into it.
  - It reads `tenant_modules` through the same request-scoped `tenant_db` (cached dependency, same RLS transaction) with a bound key.
  - A missing or disabled row gives the same 403 `module not enabled`. It fails closed (`not None`).
- **Bypass probes** (all on `/api/v1/fees`, `Host: al-noor.localhost`). None reached a handler without the guard:

| Request | Result |
|---|---|
| `GET /api/v1/fees/` and `GET /api/v1/fees%2F` | 307 redirect to the canonical path, no handler run |
| `HEAD`, `OPTIONS`, `POST` | 405 |
| `//fees`, `/FEES`, `/API/v1/fees`, `/fees/x` | 404 |

- **Registry tests** (`tests/test_modules_flags.py`): every non-core `/api/v1` route must carry exactly its own prefix's guard; a router included without the registry fails the test; duplicate keys raise; no imports between modules (AST check). The 404 vs 403 difference reveals only which module keys exist in our code (product info, not school data). Whether a module is on for a school is shown by `/tenant` anyway.
- **Function test** allows exactly three SECURITY DEFINER functions, all owned by fss_owner. The seed has no secrets.

### Findings
No critical or high findings.

| # | Sev | Where | Scenario | Fix | Owner |
|---|---|---|---|---|---|
| T1 (carried) | medium | `app/modules/*/__init__.py` placeholders, `api_v1.py` branches | No authentication: anyone can call `GET /api/v1/<module>` for any school via `Host`. The module guard is a plan/entitlement check, **not** an access check. The placeholders return no data, but every real module endpoint in M2–M5 inherits this gap until M1 lands. | In M1: auth by default in `CurrentTenantDB` (JWT tenant == resolved tenant), explicit public opt-in only for `/tenant`, and a route-auth test that walks `iter_route_contexts` like the module test does. **Blocks any non-local deploy.** | fss-backend (M1) |
| F1 | low | `migrations/versions/0003_feature_flags.py:38-40` | Flag stage changes (e.g. turning on `fees_v2` for all schools) are stamped with who and when, but there is no before/after history. The changes are psql-only today, so nothing is exposed yet. | When the super-admin toggle API arrives in M1, write module and flag changes to the platform audit log (R9.10), with the old and new stage plus a reason. | fss-backend (M1) |
| F2 | low | `app/api_v1.py:46-68` | The pre-login `/tenant` now lists enabled flag keys. Anyone can see that a given school is in a pilot (e.g. `dashboard_v2`) and learn unreleased feature names. These are the school's own keys and no other school's data, so it is not a cross-tenant leak. | Acceptable for now. If pilot names become sensitive, return flags only after login, or give pilot flags neutral names. | fss-backend (optional) |
| F3 | info | Starlette `redirect_slashes` | The 307 `Location` is built from the client's `Host` header (`http://<Host>/...`). The attacker can only redirect themselves today. Behind a proxy or cache it is the usual host-header/cache-poisoning surface, and the scheme is `http`. | At deploy time: `TrustedHostMiddleware` (or proxy host allow-list), proxy headers for https, and no caching of redirects. | fss-backend (deploy slice) |

### Verdict: **PASS**
No critical or high findings. The flag function cannot reveal other schools' pilots, has a pinned `search_path`, and fails closed when no tenant or a bad tenant is set. The module guard covers every module route, and none of the bypass variants reach a handler. The catalog guards still hold with no allow-list changes. **T1 (no auth) now also covers the four placeholder module endpoints and must be fixed in M1 before any non-local deploy.**

## QA
_fss-qa, 2026-12-22_

**Setup:** Git Bash, make by its full winget path, no `.env` (dev values exported in the shell). I did not touch the other containers (omni-*, covis-*).

**1. As a new developer:**
- `make dev`: healthy.
- `make migrate`: exit 0.
- `make seed` twice: idempotent.
- `make test`: api **59 passed** (60 with my addition), web **43/43**.
- `make lint`: ruff, format and mypy ("no issues found in 31 source files") clean; eslint and tsc clean.

**2. Per school (curl)**
| Host | `/tenant` modules / feature_flags | students | attendance | fees | announcements |
|---|---|---|---|---|---|
| al-noor.localhost | `[attendance, fees, students]` / `[dashboard_v2]` | 200 | 200 | 200 | **403** `{"detail":"module not enabled"}` |
| city-grammar.localhost | `[announcements, attendance, students]` / `[]` | 200 | 200 | **403** (same generic body) | 200 |
`/tenant` keys: `feature_flags, logo_url, modules, name, primary_color, primary_foreground_color, short_name, show_powered_by` (no status, limits, ids or stages).

**3. As fss_owner in psql** (with `app.tenant_id` + `app.user_id` set, so changes are stamped)
- **Module off/on (al-noor `students`):**
  - Off → next request: al-noor `/students` **403**; city-grammar `/students` 200; al-noor `/attendance` and core `/branches` 200; `/tenant` modules `[attendance, fees]`.
  - On again → **200**. The `students_cap: 1500` limit and al-noor's 4 branches are unchanged, and `updated_by` shows my QA actor.
- **`dashboard_v2` walk** (`/tenant` feature_flags on the next request, no restart):

| Stage | al-noor | city-grammar |
|---|---|---|
| seed (pilot, al-noor) | `[dashboard_v2]` | `[]` |
| off | `[]` | `[]` |
| pilot (al-noor) | `[dashboard_v2]` | `[]` |
| pilot + city-grammar added | `[dashboard_v2]` | `[dashboard_v2]` |
| general | `[dashboard_v2]` | `[dashboard_v2]` |
| retired | `[dashboard_v2]` | `[dashboard_v2]` |
| off | `[]` | `[]` |
| restored (pilot, al-noor only) | `[dashboard_v2]` | `[]` |

- city-grammar's pilot row INSERT and DELETE are in city-grammar's `audit_log`.
- **Restored to seed:** `dashboard_v2` = pilot (al-noor), `attendance_qr` = off, no city-grammar pilot row, al-noor students on. I then ran `make seed` again; the curl table above was re-checked and is unchanged.

**4. Edge cases**
- Module keys not in the registry: `/api/v1/transport`, `/api/v1/nope`, `/api/v1/students/x` → **404** for both schools.
- Even with an enabled `transport` row inserted into `tenant_modules` for al-noor: still **404** (no route). Row deleted afterwards.
- Turning a module off in one school did not affect the other (`students` above). Each school's own off module (announcements / fees) is independent too.
- Unknown host and suspended school before the guard: covered by the backend tests (`test_module_guard_runs_after_tenant_resolution`); slice 2 QA checked them with curl.

**5. Web:** `make e2e` **89/89 passed**.

**6. `make down`:** containers and network removed; `fss-lms_pgdata` kept. No FSS containers or servers are left. Test schools are cleaned up (2 tenants).

**Test added** (gap: a key that is enabled in the DB but not registered in code): `apps/api/tests/test_modules_qa.py`, 1 test. It enables `transport` for a test school and checks that `/api/v1/transport`, `/api/v1/nope` and `/api/v1/students/x` all return 404. `make test-api` **60 passed**, lint clean.

**Bugs:** none.

**Notes (not blocking)**
- **Q1 (low, fss-backend):** `/tenant` lists every enabled `tenant_modules` key from the DB, even one that is not in the code registry. With my test row, `transport` appeared in `modules` while `/api/v1/transport` was 404. A typo in seed or psql would show a menu item the API can't serve. Suggest filtering `/tenant` modules to `REGISTRY` keys, or a check constraint or seed check, when the super-admin toggle API lands (M1).
- T1 (no auth) still covers the module placeholders and branches: it **blocks any non-local deploy** (M1). F1/F2/F3, S1/S2/S4/S8 stay open as agreed.
- `.env.example` is still missing; the lead or the owner must create it.

**Verdict: READY FOR OWNER**

**How the owner can try it**
1. With your `.env` in place: `make dev`, `make migrate`, `make seed`.
2. See what each school has switched on:
   - `curl -H "Host: al-noor.localhost" http://127.0.0.1:8000/api/v1/tenant`: Al-Noor has attendance, fees and students, plus the pilot feature `dashboard_v2`.
   - The same with `city-grammar.localhost`: it has announcements instead of fees, and no pilot features.
3. Try a module that is off:
   - `curl -H "Host: al-noor.localhost" http://127.0.0.1:8000/api/v1/announcements` → "module not enabled".
   - `curl -H "Host: city-grammar.localhost" http://127.0.0.1:8000/api/v1/fees` → "module not enabled".
   - The other modules answer normally.
4. Switching modules and flags on or off is done in the database for now (the Super Admin screen for it comes in M1). Changes apply to the very next request, with no restart.
5. `make test`, then `make down` when finished. Your data is kept.
