# Handoff: Phase 0B slice 4: OpenAPI → generated TS client, web shell reads the school from the API

- **Milestone:** Phase 0B (backend foundation)
- **Branch:** feature/phase-0b-foundation
- **Feature flag:** n/a (plumbing)
- **Goal (one line):** The web app's school shell (name, logo, colours, enabled modules, feature flags) comes from the real API through a generated TypeScript client, and `make gen-client` keeps the client in sync with the API.
- **Scope:**
  - **Backend (fss-backend):**
    - Script/target to export the OpenAPI JSON without a running DB (`make openapi` → `packages/api-client/openapi.json`); stable operation ids and response models (Pydantic) for `/api/v1/tenant` and `/api/v1/branches` so generated names are clean.
    - QA Q1 from slice 3: `/api/v1/tenant` lists only module keys that exist in the code registry.
    - CORS: none needed if the web calls the API **server-side** only (preferred). Note it.
  - **Frontend (fss-frontend):**
    - `packages/api-client` (pnpm workspace package): generated types + a tiny typed fetch client (pick one boring, maintained generator, e.g. `openapi-typescript` + `openapi-fetch`; no hand-written API types, per fss-frontend rules). `make gen-client` = export OpenAPI + generate; CI checks the committed client is up to date.
    - `apps/web/lib/tenant.ts#getCurrentTenant` (the swap point from slice 0A): when `API_URL` is set, fetch `/api/v1/tenant` **server-side**, forwarding the incoming Host; in local dev (web on `localhost:3000`) the school comes from the existing `fss_school` cookie and is sent as `Host: <slug>.localhost` (or `X-Tenant`, dev only). Map the API shape to the existing `TenantContext` used by the shell. Unknown school → existing not-found; API down → clear error page (no silent fallback to another school).
    - When `API_URL` is **not** set, keep using the mocks (so existing e2e and the offline prototype still work). Document both modes.
    - Only the shell/branding/modules/flags switch to the API. All other screens (students, fees, attendance, platform console) stay on mocks until their milestones.
    - Manifest route and icons use the same tenant source.
  - Tests: unit test for the API→`TenantContext` mapping; e2e still passes in mock mode; one e2e or integration run in API mode against the dev stack (both schools show their own name/colour/menu from the API; turning a module off in the DB hides it in the menu after reload).
- **Out of scope:** auth, wiring other screens, super-admin API, deploy.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

## Backend

_fss-backend, 2026-12-22_

### What changed
- **`make openapi`** runs `python -m app.openapi_export ../../packages/api-client/openapi.json` (`apps/api/app/openapi_export.py`).
  - It imports the app without starting the lifespan, so it needs **no DB and no `DATABASE_URL`**.
  - Output is `json.dumps(indent=2, sort_keys=True)` plus a newline, with LF line endings, and it creates the folder if needed.
  - I created only `packages/api-client/openapi.json`. **No `package.json`**: the package itself is yours.
- **Operation ids:**
  - Explicit: `getTenant`, `listBranches`, `createBranch`, `health`, `healthDb`.
  - Every other route gets camelCase `<tag><FunctionName>` from `generate_unique_id_function` in `app/main.py`: `studentsModuleInfo`, `attendanceModuleInfo`, `feesModuleInfo`, `announcementsModuleInfo`.
- **Schema names** (models renamed for clean generated names): `PublicTenant` (was PublicTenantOut), `Branch` (was BranchOut), `BranchCreate` (was BranchIn), and a new `ApiError {detail: string}` in `app/core/schemas.py`.
- **Error responses** are now documented on every tenant-scoped route (api_v1 router and module routers): **403** (school suspended, or module/feature off) and **404** (unknown school). `createBranch` also documents 401 (no acting user) and 422; `healthDb` documents 503.
- **QA Q1:** `/api/v1/tenant` `modules` now lists only enabled keys that **exist in the code registry** (`REGISTRY`, filtered with `module_key = ANY(:keys)`). The test enables a `transport` row: it is not listed, and `/api/v1/transport` is 404.
- **Tests:** `tests/test_openapi.py`:
  - the export runs in a subprocess **without** `DATABASE_URL` and is byte-identical to the in-process output;
  - **the committed `openapi.json` must equal the current schema**, so a stale file fails `make test` and CI ("run `make openapi`");
  - operation ids are unique and have the expected names;
  - `PublicTenant` fields are all required.
- AGENTS.md Commands has a `make openapi` row.
- **CORS: none added, on purpose.** The web calls the API **server-side only** (Next.js server components/route handlers), so the browser never calls the API origin. If a browser call is ever needed, add an explicit per-school origin allow-list (never `*`); that is a security review item.

### Verified (2026-12-22)
- `make openapi` twice, with `DATABASE_URL` unset; `diff` shows the two outputs are **identical**.
- `make test`: **api 64 passed**, web 43/43. `make lint`: clean (mypy strict on 35 files; eslint/tsc unaffected by the folder that has no package.json).
- CI path on a throwaway tmpfs Postgres: roles, migrate (3), **64 passed**.
- With the dev stack up, curl matches the shapes below. `make down` done; only omni-*/covis-* are running.

### For fss-frontend: exact response shapes
`GET /api/v1/tenant` (public, pre-login), operationId `getTenant`, schema `PublicTenant`. All fields are always present:
```json
{
  "name": "Al-Noor Public School",
  "short_name": "Al-Noor",
  "logo_url": "/mock/logos/al-noor.svg",
  "primary_color": "#15803d",
  "primary_foreground_color": "#ffffff",
  "show_powered_by": true,
  "modules": ["attendance", "fees", "students"],
  "feature_flags": ["dashboard_v2"]
}
```
- `logo_url`, `primary_color` and `primary_foreground_color` can be `null` if a school has no branding row. Fall back to the platform default theme; `short_name` already falls back to `name`.
- `modules` holds only enabled keys that exist in code, sorted. `feature_flags` holds the flag keys on for this school, sorted. There are no ids, slug, status, timezone, currency or limits (security T6).
- The mapping to `TenantContext`: `tenant.name` ← `name`; `branding.short_name/logo_url/primary_color/primary_foreground_color/show_powered_by` ← same names; modules → `{module_key, enabled: true}` for each key, with others treated as off.
  - The API gives no `id`/`slug`/`status`/`timezone`/`currency`/`limits`. Take `slug` from the host or cookie you resolved.
- Errors: unknown host → **404** `{"detail":"school not found"}`; suspended → **403** `{"detail":"school suspended"}`. Show the not-found page or a "school suspended" page. Never fall back to another school.

`GET /api/v1/branches`, operationId `listBranches`, returns `Branch[]` (main campus first, then by name):
```json
[{"id": "6b1d2c1e-0000-4000-8000-0000000001b1", "tenant_id": "6b1d2c1e-0000-4000-8000-000000000001",
  "name": "Main Campus", "address": "Model Town, Lahore", "is_main": true}]
```
`POST /api/v1/branches`, operationId `createBranch`, takes body `BranchCreate {name: string 1-200, address?: string|null ≤500}` and returns 201 `Branch`. It returns 401 without a user; in dev mode the fixed dev user is used. Not needed for this slice.

Module placeholders: `GET /api/v1/<key>` → `{"module": "<key>"}`, or 403 `{"detail":"module not enabled"}`.

### For fss-frontend: dev stack for API-mode testing
- There is no `.env`, so export these in the shell first:
  - `POSTGRES_PASSWORD`, `FSS_OWNER_PASSWORD`, `FSS_APP_PASSWORD`
  - `DATABASE_URL=postgresql+asyncpg://fss_app:<app pw>@127.0.0.1:6432/fss`
  - `MIGRATION_DATABASE_URL=postgresql+asyncpg://fss_owner:<owner pw>@127.0.0.1:5433/fss`
  - The dev values are in `docs/handoffs/0b-api-skeleton.md` (the `.env.example` block).
- Then run `make dev && make migrate && make seed` (GNU make: `/c/Users/Xeven/AppData/Local/Microsoft/WinGet/Packages/ezwinports.make_Microsoft.Winget.Source_8wekyb3d8bbwe/bin/make` if it isn't on PATH).
- API: **`http://127.0.0.1:8000`** (127.0.0.1 only). The school is picked by the **Host** header: `Host: al-noor.localhost` or `Host: city-grammar.localhost`. The compose API runs with `DEV_MODE=true` and `APP_ENV=local`, so **`X-Tenant: <slug>`** also works (dev only; ignored otherwise).
  - In local dev, send **`X-Tenant: <slug>`** from the Next.js server to `http://127.0.0.1:8000`. On this machine Node **cannot resolve** `al-noor.localhost` (`dns.lookup` → ENOTFOUND; checked), and Node's `fetch` is not a reliable way to override `Host`. For non-local environments, forwarding the real host needs a decision (for example undici `request` with a `host` header, or a reverse proxy in front). Flag this to the lead and security; X-Tenant must stay dev-only.
- To try "module off hides the menu item", as fss_owner via psql:
  ```
  docker compose -f infra/docker-compose.yml exec -T -e PGPASSWORD=$FSS_OWNER_PASSWORD postgres psql -h 127.0.0.1 -U fss_owner -d fss -c "BEGIN; SELECT set_config('app.tenant_id','6b1d2c1e-0000-4000-8000-000000000001',true), set_config('app.user_id','00000000-0000-7000-8000-00000000d001',true); UPDATE tenant_modules SET enabled=false WHERE module_key='fees'; COMMIT;"
  ```
  Then reload (no cache). Run `make seed` again to restore it? **No**: the seed is insert-only (`ON CONFLICT DO NOTHING`), so set `enabled=true` the same way.
- `make down` when done (keeps the DB volume).
- After any API change: run `make openapi`, then regenerate the client. `make test` fails while `openapi.json` is stale.

### Notes for fss-security
- No CORS middleware (server-side calls only). `/openapi.json`, `/docs` and `/redoc` are still public (S8): turn them off or protect them before a non-local deploy.
- `/api/v1/tenant` content is unchanged apart from the registry filter. T1 (no auth on school endpoints) is still open for M1.

### Known gaps
- `make gen-client`, TS generation and the CI "client up to date" check are frontend's. The backend test already guards `openapi.json` freshness.
- `/health` responses are typed as `dict[str, str]` (generic object in the schema); they are not part of the client's needs.

## Frontend

_fss-frontend, 2026-12-22_

### What changed
- **`packages/api-client`** (`@fss/api-client`, pnpm workspace package):
  - Generator: `openapi-typescript` 7.13.0 (types) + `openapi-fetch` 0.17.0 (typed fetch).
  - `src/schema.d.ts` is generated from `openapi.json` and committed (`do not edit`).
  - `src/index.ts`: `createApiClient(baseUrl, headers)` + aliases `PublicTenant`, `Branch`, `ApiError` of the generated types. No hand-written API types.
  - `README.md` explains both files and how to update them.
  - pnpm warns that `openapi-typescript` 7.13 has a peer `typescript@^5`; the repo uses TS 6.0.3. Generation and `--check` work.
- **`make gen-client`** = `make openapi` + `pnpm --filter @fss/api-client generate`.
  - **Up-to-date check:** `make lint-web` (and so `make lint` and the CI web job) now also runs `pnpm --filter @fss/api-client check` (`openapi-typescript --check`); it fails when `schema.d.ts` does not match `openapi.json`. I tested a stale file and it fails. Backend's test already checks that `openapi.json` matches the API.
  - `.gitattributes`: `openapi.json` and `schema.d.ts` stay LF. With `core.autocrlf=true` a CRLF checkout would make the byte-for-byte checks fail on Windows.
  - AGENTS.md Commands has a `make gen-client` row, and the `make lint` row mentions the check.
- **Tenant source** (`apps/web/lib/tenant.ts`, the 0A swap point):
  - `resolveTenant(slug)` gives `ok | not_found | suspended | unavailable`.
  - **API mode** (`API_URL` set): `GET /api/v1/tenant` from the Next.js server only, with `cache: "no-store"` and a 5 s timeout; 404 → not_found, 403 → suspended, other status / network error → unavailable.
  - **Mock mode** (no `API_URL`): `mocks/tenants.ts` as before.
  - `getTenantResult()` (cached per request) reads the `fss_school` cookie. No cookie gives the first demo school (`al-noor`), the same default as 0A; this is the prototype default, not a fallback after an error.
  - **Dev only:** with `FSS_DEV_TENANT_HEADER=1` the server sends `X-Tenant: <slug>` to `API_URL` (`http://127.0.0.1:8000`).
  - **Non-dev:** no `X-Tenant` is sent. There is a `TODO(deploy slice)` in `resolveTenant`: forwarding the incoming host needs an API change and a security review. Until then a non-dev call gets "not found" (never another school).
- **Mapping** (`lib/tenant-map.ts`, pure): `fromPublicTenant(slug, api)` → `ShellTenant` (`tenant {slug, name}`, `branding`, `modules` for the 4 known keys with `enabled`, `feature_flags`); `fromMock(ctx)` gives the same shape from the mocks.
  - Null `primary_color` / `primary_foreground_color` → platform default `#171717` / `#ffffff`; null `logo_url` → no logo (`<img>` not rendered; favicon uses the PNG icon route).
  - Defensive: colours must be `#rrggbb` (they go into CSS variables) and logos must be `/path` or `https://` (`//host` and `javascript:` are dropped). Unknown module keys are ignored.
  - `AppShell` and `enabledModules` now take `ShellTenant` (the mock `TenantContext` still exists for the prototype data).
- **Error pages** (`app/layout.tsx` + `components/tenant-status.tsx`): when the school can't be loaded, the root layout renders a neutral page **instead of** the app:
  - "School not found"
  - "School portal paused" (suspended: "Please contact the school office.")
  - "We can't reach the school's server" + **Try again** (a GET form, full reload)
  - Theme colour is neutral; there is no manifest. Strings are in i18n (`tenantStatus.*`).
  - `getCurrentTenant()` (used by pages) stops with `notFound()` / an error so a page started in parallel never renders another school.
- **Manifest + icons** (`/manifest/<slug>`, `/manifest/<slug>/icon/<size>`) use `resolveTenant(slug)` (same source): 404 not found, 403 suspended, 503 API down. The SVG icon entry is left out when there is no logo.
- **proxy.ts:** in API mode `?school=` accepts any well-formed slug (`[a-z0-9-]`, ≤ 63) and the API decides; mock mode still only accepts the mock schools.
- The login page's demo school switcher still lists the two mock schools (same slugs as the seed). All other screens (students, fees, attendance, teacher, parent, platform console) stay on mocks, keyed by slug as before.
- `playwright.config.ts` (mock e2e) now forces `API_URL=""` for its server, so an exported `API_URL` can't switch the mock suite to API mode.

### Both modes
| Mode | How | Tenant from |
|---|---|---|
| Mock (default, CI e2e) | `pnpm build && pnpm start` (no `API_URL`) | `mocks/tenants.ts` |
| API (local dev) | export the dev env, `make dev && make migrate && make seed`, then `API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 pnpm --filter web dev` (or `build` + `start`) | `GET /api/v1/tenant` with `X-Tenant` |

### API-mode check (`apps/web/playwright.api.config.ts` + `e2e-api/shell-api.spec.ts`, script `pnpm --filter web e2e:api`; not part of `pnpm e2e`)
It builds and starts next on :3200 with `API_URL` + `FSS_DEV_TENANT_HEADER=1`. Run on 2026-12-22 against the dev stack (dev placeholder values from the 0b-api-skeleton `.env.example` block exported; no `.env` file):
1. Stack up: **2 passed**. Al-Noor shows its name, green header `rgb(21,128,61)` and menu Dashboard/Students/Attendance/Fees/Settings; City Grammar shows its name, blue `rgb(29,78,216)` and Dashboard/Students/Attendance/Announcements/Settings. `/manifest/city-grammar` comes from the API; `/manifest/no-such-school` → 404; `/login?school=no-such-school` → "School not found", no other school's name.
2. Module off: as fss_owner in psql (the backend's command) `UPDATE tenant_modules SET enabled=false WHERE module_key='fees'` for al-noor. With `MODULE_OFF=fees`: **2 passed**: the Al-Noor menu has no Fees after a reload, and `curl` of `/admin/fees` shows "Page not found". **Restored** with `enabled=true`; the API lists `["attendance","fees","students"]` again.
3. API down: `docker compose -f infra/docker-compose.yml stop api`, then with `API_DOWN=1`: **1 passed**: "We can't reach the school's server" + Try again, and no other school. `curl /manifest/al-noor` → 503.
4. `make down` at the end (volume kept). Only the stack's own containers were touched; omni-*/covis-* kept running. My `next start` on :3201 (manual curl checks) was stopped by PID.

### Checks (2026-12-22, repo root, mock mode)
- `pnpm lint`: pass. `pnpm typecheck`: pass. `pnpm --filter @fss/api-client check`: up to date (also after `make gen-client`: no diff).
- `pnpm test`: 9 files, **47/47** pass. New `lib/tenant-map.test.ts` (4 tests): the full mapping, null branding → defaults/no logo, unknown modules + unsafe colour/logo dropped, and the mock mapping.
- `pnpm build`: pass. `pnpm e2e` (mock): **89/89** pass. Port 3100 free afterwards. `pnpm install --frozen-lockfile`: OK.

### Known gaps / decisions for later
- **Host forwarding outside dev** (TODO in `lib/tenant.ts`): needs an API change (trust the host only from our server) + security review in the deploy slice.
- The status pages are served with **HTTP 200** (the root layout streams before it knows). Visible behaviour is correct; a real 404/403/503 status can come with the host-based routing in the deploy slice (or Next's `global-not-found`).
- API down logs one server error per request (`TenantUnavailableError`): intended, it is a real outage.
- The prototype screens' mock data is still keyed by slug; a school that exists only in the API (not in the mocks) would fail on admin/teacher/parent pages. Only the 2 seeded schools exist now.

### What fss-pwa-mobile should check
- The 3 status pages at 360 (not found / suspended / API down): text wraps, the Try again button is 44px, the neutral theme colour, and no manifest link (the page must not be installable as a school app).
- In API mode, the manifest and PNG icons for both schools are unchanged (`/manifest/<slug>`, `/icon/192|512`). A school with no logo has no SVG icon entry (PNG only).
- Nothing else changed visually in mock mode.

### What fss-security should check
- `X-Tenant` is only sent when `FSS_DEV_TENANT_HEADER=1` (dev). Make sure the deploy never sets it, and that the API ignores `X-Tenant` outside `DEV_MODE` (backend says it does).
- The API is called server-side only (no CORS, the browser never sees `API_URL`). `API_URL` is a server env var (not `NEXT_PUBLIC_`).
- Branding from the API is sanitised before use: colours must be `#rrggbb` (CSS variables on `<html>`), and `logo_url` must be `/path` or `https://` (into `<img src>` and the manifest). Review whether `https://` logos should be limited to our own storage host later.
- `proxy.ts` in API mode accepts any well-formed slug into the `fss_school` cookie (prototype picker); the API decides, and unknown → not found. The cookie is not httpOnly (prototype); this goes away with host-based routing.
- No fallback to another school on 404/403/5xx/timeout (unit + API-mode tests). The status pages show no school data.
- The host-forwarding TODO is the open item.

### Fix 2026-12-22 (security C1, C3)
- **C1 (logo sanitiser):** `apps/web/lib/tenant-map.ts` `safeLogo` now accepts only a same-origin path. The value must start with `/` and contain no backslash, and `new URL(value, "https://base.invalid")` must keep that origin. It returns pathname + search. `https://` logos are now refused too; our storage host gets allow-listed when object storage arrives. Unit tests in `lib/tenant-map.test.ts` reject `/\\evil.example/x.png`, `//evil.example/x.png`, `https://evil.example/x.png`, `javascript:alert(1)`, `data:image/svg+xml;base64,...`, `/<TAB>/evil.example/x.png` and relative `mock/logos/al-noor.svg`. They accept `/mock/logos/al-noor.svg`.
- **C3 (X-Tenant dev only):** the new `apps/web/lib/dev-tenant-header.ts` `devTenantHeader()` returns true only when `FSS_DEV_TENANT_HEADER=1` **and** `FSS_ENV=local` are both set. If the flag is set alone, it is refused and logged once to the server log. `lib/tenant.ts` uses it, and `playwright.api.config.ts` sets `FSS_ENV=local`. The unit test is `lib/dev-tenant-header.test.ts`. `lib/tenant.ts` now starts with `import "server-only"` (package `server-only@0.0.1`), and the build, proxy included, still compiles.
- **Checks (repo root):** `pnpm lint` OK, `pnpm typecheck` OK, `pnpm test` 49/49, `pnpm --filter web build` OK, mock `pnpm e2e` 89/89. API mode (`make dev/migrate/seed`, `pnpm --filter web e2e:api`): 2 passed, 1 skipped (the API-down case only runs with `API_DOWN=1`; it passed in the earlier run). `make down` was run afterwards.
- **Deploy prerequisites, deferred on purpose:**
  - **C2:** outside dev, take the school slug from the API by forwarding the incoming host. No `fss_school` cookie or school picker.
  - **C4:** lock down or hide the API `/docs`, `/redoc` and `/openapi.json` in production.

## PWA / Mobile

_2026-12-22, fss-pwa-mobile._ No code changes made. Production builds (`next start`) in three setups:
- **Mock mode:** no `API_URL`, port 3100.
- **API mode on the real dev stack:** `make dev/migrate/seed` with the env from 0b-api-skeleton, `API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1`. `make down` was run at the end; volumes were kept and the omni-*/covis-* containers were not touched.
- **Local stub API on 127.0.0.1:8099 (scratchpad, not in the repo):** used for the cases the seed can't produce. These are a paused school (403) and a school with null logo and colours (200).

### Screens and sizes
| Screen | 360x800 | 1280 | Result |
|---|---|---|---|
| School not found (unknown slug, mock and API) | yes | yes | Neutral text, no manifest or icon links, theme `#171717`, no overflow. Manifest route returns 404. |
| School portal paused (stub 403) | yes | yes | Neutral text that wraps, centred `max-w-md` card (448px) at 1280, no manifest or icons, no overflow. Manifest route returns 403. |
| We can't reach the school's server (API down) | yes | yes | "Try again" is 90x44, sits mid-screen within thumb reach, and reloads (still unavailable while the API is down). No manifest. Manifest and icon routes return 503. |
| Null branding: login + admin shell (stub) | yes | yes | Header `#171717` with white text, no `<img>`, theme-color `#171717`. The long name ("Government Girls Higher Secondary School No. 2 Model Town") gets an ellipsis at 360 and shows in full at 1280. Sign out stays 44px. |
| Null-branding manifest/icons | n/a | n/a | theme `#171717`, PNG-only icons (no SVG logo entry), 512 maskable icon is a dark square with white initials "G2". Apple icon 180 is linked. |
| Manifest/icons from the API (al-noor, city-grammar) | n/a | n/a | Same output as in mock mode. Icon PNG byte sizes match slice 0A exactly. |
| Phase 0A screens, mock mode (al-noor: admin dashboard/students/new student/fees/collect/settings, teacher home/attendance, parent home/attendance/fees) | yes | n/a | Unchanged: correct header and logo, no horizontal scroll, no targets under 44px. |
| Phase 0A screens, API mode (city-grammar: admin, students, new student, settings, teacher home/attendance, parent home/attendance/announcements) | yes | n/a | Unchanged. Blue header from the API with logo, the menu follows the API modules, no overflow, no small targets. |

Screenshots (4) in `docs/handoffs/screenshots/0b-api-client/`: `360-school-not-found.png`, `360-cant-reach-server.png`, `360-null-branding-admin.png`, `icon-no-brand-512.png`.

### Notes (not blocking)
- **fss-frontend:** a school that exists only in the API (not in the mocks) crashes `/admin` with "Something went wrong", because the screens still read mock data by slug. This is already a known gap and will be fixed when the screens are wired. For testing I gave the stub the slug `al-noor`.
- **fss-frontend (minor):** for a paused school, `/manifest/<slug>` returns 403 but `/manifest/<slug>/icon/<size>` returns 404. Either is fine; aligning them would be tidier.
- Status pages return HTTP 200 (frontend already knows). They also log a `/favicon.ico` 404 in the console. This is harmless.
- The paused and not-found pages have no action. That is fine for production host-based routing. In the prototype, the school switcher is only on `/login`, so a demo user stuck on a paused cookie has to clear it or open `?school=` directly.

**Verdict: PASS**

## Security

_fss-security, 2026-12-22_

### Scope and method
I reviewed the uncommitted diff for both apps:
- **api:** `openapi_export.py`, `main.py` operation ids, `core/schemas.py`, the health/api_v1/modules response docs, and `test_openapi.py`;
- **web:** `lib/tenant.ts`, `lib/tenant-map.ts`, `proxy.ts`, `app/layout.tsx`, the manifest and icon routes, `components/tenant-status.tsx`, `next.config.ts`, and the Playwright configs;
- **other:** `packages/api-client`, the Makefile, `.gitattributes` and CI.

I did not start the stack. I ran the logo sanitiser against edge cases in Node, and ran `pnpm audit` and `pip-audit` on the locked dependencies.

### Verified OK (evidence)
- **A browser user can't pick the school the web server asks for in a non-dev build.** `X-Tenant` is added only when `FSS_DEV_TENANT_HEADER === "1"` (`lib/tenant.ts:39-43`). Without it, the server-side call carries no school and gets "not found", never another school. Even if the header leaks into a deployed web build, the API ignores `X-Tenant` unless `DEV_MODE` is on, and DEV_MODE refuses to start outside `APP_ENV=local` (slice 2, T4). The `fss_school` cookie and `?school=` only steer the call in dev.
- **No fallback to another school.** 404 → not_found, 403 → suspended, and any other status, network error or timeout → unavailable (`lib/tenant.ts:48-57`). The root layout then renders a neutral status page in place of the app, with no branding, no manifest and no school data. `getCurrentTenant()` stops any page that started rendering in parallel.
- **Server-side only, with a timeout.** `API_URL` and `FSS_DEV_TENANT_HEADER` are plain server env vars (no `NEXT_PUBLIC_`), read in `lib/tenant.ts` (imports `next/headers`, so it's server-only) and in `proxy.ts`. The fetch uses `cache: "no-store"` and `AbortSignal.timeout(5000)`. No CORS was added on the API.
- **Branding colours:** `^#[0-9a-fA-F]{6}$`, anchored, so no `;`, `url(` or `}` can reach the CSS variables or the `ImageResponse` style. Bad values fall back to the platform default.
- **Branding logo:** `javascript:`, `data:`, `//host` and values with leading whitespace are rejected. The logo is used only in `<img src>`, metadata icons and manifest `icons[].src`, none of which run script (SVG in `<img>` is not scripted).
- **Branding text:** names are rendered as React text or written with `JSON.stringify` (the manifest). There is no `dangerouslySetInnerHTML` anywhere.
- **Error output:** the manifest and icon routes return only `not_found` / `suspended` / `unavailable` with 404/403/503. There is no stack trace or API URL in any response. The status pages show only i18n text.
- **openapi.json:** no `servers` entry, no hosts, no dev headers (`X-Tenant` is not a declared parameter), no secrets. Paths: health ×2, tenant, branches, and the 4 module placeholders. Schemas: `ApiError`, `Branch`, `BranchCreate`, `PublicTenant`, plus validation errors. The export runs without a DB or `DATABASE_URL`.
- **Stale checks:**
  - API side: `test_openapi.py` requires the committed `openapi.json` to equal the live schema (runs in `make test-api` / CI).
  - Web side: `make lint-web` runs `openapi-typescript --check` (CI web job).
  - Both files are pinned to LF in `.gitattributes`.
  - CI still has `permissions: contents: read`, no `pull_request_target`, and no secrets.
- **Dependencies:** `openapi-fetch` 0.17.0 (runtime) and `openapi-typescript` 7.13.0 (dev) are both exact pins. `pnpm audit` and `pip-audit` (locked `uv.lock`) both report **no known vulnerabilities**. The `typescript@^5` peer warning is functional, not security.

### Findings
No critical or high findings.

| # | Sev | Where | Scenario | Fix | Owner |
|---|---|---|---|---|---|
| C1 | low | `apps/web/lib/tenant-map.ts:30` (`safeLogo`) | **Verified in Node:** `"/\\evil.example/x.png"` passes `/^\/(?!\/)/`, and browsers turn `\` into `/`, so it loads from `https://evil.example/x.png`. Any `https://` host is also accepted. If branding is ever set wrongly or maliciously (e.g. by a school admin once a settings screen exists), every visitor's browser, including parents', loads a third-party image that sees their IP and user agent. The same image appears on the super-admin console (`platform/school-detail.tsx`). There is no script execution. | Parse instead of using a prefix regex: `const u = new URL(v, "https://base.invalid")`. Accept only if `u.origin === "https://base.invalid"` (a same-origin path), or if the origin is in an allow-list of our storage/CDN host(s). Also validate `logo_key` on the API/DB side (a CHECK like the colour checks, or object-storage keys only), so the API is the primary defence. | fss-frontend (sanitiser), fss-backend (DB/API check, when branding editing lands) |
| C2 | medium (deploy prerequisite) | `apps/web/proxy.ts:25-28`, `lib/tenant.ts:61-64`, `lib/tenant-map.ts:32-34` | In API mode `proxy.ts` puts any well-formed slug from `?school=` into a long-lived, non-httpOnly cookie. `fromPublicTenant(slug, …)` then sets `tenant.slug` **from that cookie**, not from the API. That is harmless today because non-dev resolution yields not-found. Once host forwarding exists, the API data comes from the Host while the slug still comes from the cookie. A user on school A's domain with `fss_school=city-grammar` would see A's branding mixed with B's manifest URL and the slug-keyed screen data. A link like `?school=x` could also quietly log users out and switch them (prototype logout-CSRF). | In the deploy slice, turn off the `?school=` picker and `fss_school` cookie outside dev. Derive the slug from the same source as the API resolution: add the public `slug` to `PublicTenant` (it is already in the hostname), or take it from the validated host. Never take it from client input. | fss-frontend + fss-backend (deploy slice) |
| C3 | low | `apps/web/lib/tenant.ts:39-43` | If `FSS_DEV_TENANT_HEADER=1` is set by mistake in a deployed web env, the web leaks the chosen slug as `X-Tenant`. The API ignores it there, so there is no school switching, only confusion: each deployment depends on the API guard alone. | Add a web-side boot or first-request guard that refuses `FSS_DEV_TENANT_HEADER=1` unless an explicit `APP_ENV=local`/`FSS_ENV=local` is also set (`next start` runs with NODE_ENV=production locally too, so NODE_ENV alone won't work). Optionally add `import "server-only"` to `lib/tenant.ts`. | fss-frontend |
| C4 | info | `apps/api/app/main.py`, S8 carried | `/docs`, `/redoc` and `/openapi.json` are still public on the API. The schema has nothing secret, but it maps every endpoint for an attacker. | Before the first non-local deploy, turn them off in non-local `APP_ENV`, or put them behind super-admin auth. The committed `packages/api-client/openapi.json` is enough for development. | fss-backend (deploy slice) |
| T1 (carried) | medium | all school endpoints | No authentication yet. This slice adds no new data endpoints. | M1, before any non-local deploy. | fss-backend (M1) |

### Recommendation for the deploy slice: host forwarding (required design, to be re-reviewed)
1. **The school comes from the host the user actually visited, and nothing else.** The Next.js server reads it from the incoming request (`headers().get("host")`, or `x-forwarded-host` **only** as set by our edge, e.g. Vercel, which overwrites client values; verify this on the chosen platform). It normalises the host (lowercase, strip the port and trailing dot) and checks it against an allow-list: `*.<platform-domain>` plus verified custom domains. Cookies, `?school=`, path params and client-sent `X-Forwarded-Host` are never trusted.
2. **Web → API.** Preferred: the API is **not publicly reachable** (private network or Vercel↔API allow-listed egress), and the web sends the host in a dedicated header such as `X-FSS-School-Host`, together with a **server-to-server secret** (`X-FSS-Internal: <secret>`, compared in constant time; or mTLS / an HMAC over host + timestamp). The API honours `X-FSS-School-Host` only when the secret verifies. Otherwise it uses `Host`, or rejects the request if the API is internal-only. The secret lives only in server env vars (never `NEXT_PUBLIC_`) and is rotated.
3. **API hardening:**
   - `TrustedHostMiddleware` with the platform domain wildcard plus the API's own host;
   - uvicorn `--proxy-headers --forwarded-allow-ips=<proxy IPs only>`, never `*`;
   - never trust `X-Forwarded-Host` or `X-Forwarded-For` from arbitrary peers (this also fixes `audit_log.ip` and the F3 redirect `Location`).
4. **Caching:** every tenant-dependent response (pages, `/manifest/*`, icons, and API responses if a CDN is ever in front) must be cached **per host**, or not shared at all (`Vary: Host`, or `private`/`no-store` for HTML). Otherwise a shared cache could serve school A's page to school B (cross-school cache poisoning). The icon route sends `Cache-Control: public, max-age=86400` today; that is fine only because the URL contains the slug. Once the school comes from the host, the cache key must include it.
5. **After M1:** the API also checks that the JWT's tenant equals the resolved tenant (§2.4). The host decides which login page you see; the token decides what you may access.
6. Keep `X-Tenant` and `DEV_MODE` dev-only (already enforced on the API side; C3 adds the web side).

### Verdict: **PASS**
No critical or high findings. In non-dev builds, browser input cannot steer which school the web server asks for, and the web never falls back to another school. Branding is sanitised enough to block CSS injection and script URLs (C1 is a low-severity external-image bypass to tighten). `API_URL` stays on the server, error pages and the manifest leak nothing, the schema holds nothing sensitive, the stale checks run in CI and the dependency audits are clean. C2 and the host-forwarding design above are **prerequisites for the deploy slice**, together with T1 (M1).

## QA
_fss-qa, 2026-12-22_

**Setup:** Git Bash, make by its full winget path, no `.env` (dev values exported in the shell). I did not touch the other containers (omni-*, covis-*).

**1. Mock mode** (no `API_URL`, repo root)
- `pnpm lint`: pass.
- `pnpm typecheck`: pass.
- `pnpm test`: 10 files, **49/49**.
- `pnpm build`: pass.
- `pnpm e2e`: **89/89**.

**2. API:** `make test`: api **64 passed**, web 49/49. `make lint`: ruff, format and mypy (35 files) clean; eslint and tsc clean; `@fss/api-client check` up to date.

**3. Client sync**
- `make gen-client` on a clean tree: `openapi.json` and `schema.d.ts` have the **same md5** before and after (no diff).
- **Stale API → both checks fail.** I added a dummy `qa_dummy: str | None = None` to `PublicTenant`:
  - `pytest tests/test_openapi.py` → **2 failed** (`test_committed_schema_is_current`, and the "all PublicTenant fields required" check).
  - After `make openapi`: `pnpm --filter @fss/api-client check` → "✘ Generated types are not up-to-date!", exit 1. `make lint-web` fails the same way.
- **Reverted completely:**
  - `api_v1.py` was restored from a copy; its `git diff --stat` is the same as before my edit and has 0 `qa_dummy` lines.
  - After `make openapi`, both client files match the original md5.
  - `test_openapi.py` 3 passed; the `check` is up to date again.
  - `git status` shows the same 20 modified files as at the start.

**4. API mode** (dev stack: `make dev`, `migrate`, `seed`; web production build)
| Check | Result |
|---|---|
| `pnpm --filter web e2e:api` (`FSS_DEV_TENANT_HEADER=1`, `FSS_ENV=local`) | **2 passed, 1 skipped** (the API-down case, run separately). Al-Noor green with menu Dashboard/Students/Attendance/Fees/Settings; City Grammar blue with Dashboard/Students/Attendance/Announcements/Settings; `/manifest/city-grammar` from the API; unknown school 404 / "School not found" |
| Module off, `e2e:api` with `MODULE_OFF=fees` (al-noor fees off in psql) | **2 passed**; restored, API lists `[attendance, fees, students]` again |
| Module off, real reload (my own `next start` :3201) | al-noor `attendance` off in psql → the same cookies reload `/admin`: no Attendance link, `/admin/attendance` "Page not found"; city-grammar still has Attendance. Turned on again → back on the next reload |
| Unknown slug | `fss_school=no-such-school` → "School not found", and neither school's name is in the HTML |
| Suspended (city-grammar set suspended in psql) | "School portal paused", `/manifest/city-grammar` 403; restored to `trial` → City Grammar again |
| API down (`docker stop fss-lms-api-1`) | "We can't reach the school's server" + Try again, no school name, no API URL or error text in the HTML; `/manifest/al-noor` and `/icon/192` **503**. `e2e:api` with `API_DOWN=1`: **1 passed**. API started again |
| `FSS_DEV_TENANT_HEADER=1` **without** `FSS_ENV` (`next start` :3202) | al-noor and city-grammar both → "School not found" (no school name in the HTML); `/manifest/al-noor` 404. The server log says `FSS_DEV_TENANT_HEADER=1 ignored…`. The API log shows those calls as 404, which proves no `X-Tenant` was sent (the dev API would have honoured it) |

- Seed state restored: al-noor `[attendance, fees, students]` + `dashboard_v2`, city-grammar `[announcements, attendance, students]`, status trial.
- My servers on :3201/:3202 were stopped by PID.

**5. `make down`:** done; `fss-lms_pgdata` kept. No FSS containers or servers are left (3100/3200/3201/3202/8000/5433/6432 free).

**Tests added:** none. The gaps I checked by hand (suspended page in API mode, the flag without `FSS_ENV`) are already covered by unit tests (`dev-tenant-header.test.ts`) or need DB/env states that the opt-in `e2e:api` suite doesn't manage. They are recorded above.

**Bugs:** none.

**Notes (not blocking)**
- "FSS_DEV_TENANT_HEADER=1 ignored" is logged twice per server start, not once (probably two module instances: proxy and server). Harmless.
- A prototype screen for a school that exists only in the API still crashes (known; pwa-mobile note).
- Deploy prerequisites stay open: **C2** (slug and host from the API/host, no cookie picker), **C4** (`/docs`/`/openapi.json` locked), **T1** (auth, M1), plus S1/S2/S4. `.env.example` is still missing.

**Verdict: READY FOR OWNER**

**How the owner can try it**

*Mock mode (no backend needed, same as Phase 0A):*
1. `pnpm build`, then `pnpm start`, and open http://localhost:3000/login.
2. Everything comes from sample data. `pnpm e2e` runs all the automatic tests.

*API mode (the school's name, colours and menu come from the real API):*
1. With your `.env` in place: `make dev`, `make migrate`, `make seed`.
2. Run `pnpm --filter web build`, then start the web with: `API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 FSS_ENV=local pnpm --filter web start`.
3. Open http://localhost:3000/login?school=al-noor (green) and http://localhost:3000/login?school=city-grammar (blue). Sign in as School admin and compare the menus: Al-Noor has Fees, City Grammar has Announcements.
4. Turn a module off in the database (the psql command is in the Backend section of this handoff), then reload the page: that menu item disappears. Turn it back on the same way (`enabled=true`).
5. `http://localhost:3000/login?school=xyz` shows "School not found". If you stop the API (`docker stop fss-lms-api-1`), the page says "We can't reach the school's server".
6. To keep the generated client in sync after any API change: `make gen-client`. `make test` and `make lint` fail if you forget.
7. `make down` when finished. Your data is kept.
