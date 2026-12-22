# Handoff: Phase 0B slice 1: API skeleton, local dev stack, CI

- **Milestone:** Phase 0B (backend foundation)
- **Branch:** feature/phase-0b-foundation (stacked on feature/phase-0a-prototype)
- **Feature flag:** n/a (infrastructure)
- **Goal (one line):** `make dev` brings up Postgres 16, PgBouncer, Redis and the FastAPI app locally in Docker; `make test` / `make lint` run backend and web checks; CI runs the same on every push/PR.
- **Scope:**
  - `apps/api`: Python **3.12** (pin it; uv project), FastAPI, SQLAlchemy 2 (async, asyncpg), Alembic (empty baseline migration), Pydantic v2 settings from env, ruff + mypy + pytest. Layout per PLAN §6: `app/core/` (config, db session), `app/modules/` (empty, with a README line), `migrations/`, `tests/`.
  - Endpoints: `GET /health` (process up) and `GET /health/db` (can run `SELECT 1` through PgBouncer). Nothing else yet.
  - DB connection for the app uses a **non-owner, non-superuser role without BYPASSRLS** (RULES R1.4); migrations use a separate owner role. Create both roles in an init script for local Docker. Secrets only via env / `.env` (add `.env.example`; never commit `.env`).
  - `infra/docker-compose.yml`: postgres:16, pgbouncer (transaction mode), redis, api (uvicorn with reload). Web keeps running with `pnpm dev` on the host (don't containerise it unless trivial).
  - Root `Makefile` targets: `dev`, `down`, `migrate`, `test` (api pytest + web unit), `lint` (ruff, mypy, eslint, tsc), `e2e` (web). Must work from Git Bash on Windows and on Linux CI.
  - Tests: pytest for both health endpoints; DB test runs against the compose Postgres (or a CI service container). Note in the handoff how tests get a DB.
  - CI: `.github/workflows/ci.yml`: api job (uv, ruff, mypy, pytest with a Postgres 16 service), web job (pnpm install, lint, typecheck, unit, build; e2e optional if it is cheap with Playwright chromium). No deploy.
  - Update AGENTS.md "Commands" section with the real commands (only that section).
- **Out of scope:** tenants/RLS/audit tables, tenant middleware, auth, module registry, API client generation, Vercel/Neon deploy (later 0B slices).
- **Status:** backend ☑ · frontend n/a · pwa-mobile n/a · security ☑ · qa ☑ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

## Backend

_fss-backend, 2026-12-22_

### What changed
- `apps/api/` (uv project, Python pinned to 3.12 via `.python-version` + `requires-python = ">=3.12,<3.13"`; `uv.lock` committed)
  - `app/main.py` (FastAPI app), `app/health.py` (router), `app/core/config.py` (Pydantic settings: only `DATABASE_URL`), `app/core/db.py` (async engine/session), `app/modules/README.md` (empty modules folder)
  - `alembic.ini`, `migrations/env.py` (async, reads `MIGRATION_DATABASE_URL`, owner role), `migrations/versions/0001_baseline.py` (empty)
  - `tests/conftest.py`, `tests/test_health.py`
  - `Dockerfile` (python:3.12-slim-bookworm + uv 0.12.19, venv at `/opt/venv`, non-root user), `.dockerignore`
- `infra/docker-compose.yml`: postgres:16.16-alpine, edoburu/pgbouncer:v1.25.1-p0 (transaction mode, scram-sha-256), redis:7.4-alpine, api (uvicorn `--reload`, polling so it works on Windows bind mounts). All host ports bind to 127.0.0.1 only. Named volume `pgdata`.
- `infra/postgres/init/01-roles.sh`: creates `fss_owner`, `fss_app` and database `fss` (used by Docker init and by CI)
- Root `Makefile`, `.github/workflows/ci.yml`, `.gitattributes` (`*.sh` stays LF), AGENTS.md "Commands" section
- Endpoints: `GET /health` → `{"status":"ok"}`; `GET /health/db` → runs `SELECT 1` as `fss_app` (through PgBouncer in Docker), 200 `{"status":"ok"}` or 503 `{"detail":"database unavailable"}` (no host/user details leaked)
- No tables. Alembic creates only `alembic_version` (owned by `fss_owner`).

### .env.example: NOT created (blocked), lead please add it
The permission rules deny writing `.env.*` files, so I could not create `.env.example`. Please create it at the repo root with this content (dev-only placeholders):
```
# Local development only. Copy to .env. Never commit .env.
POSTGRES_PASSWORD=dev-superuser-change-me
FSS_OWNER_PASSWORD=dev-owner-change-me
FSS_APP_PASSWORD=dev-app-change-me
POSTGRES_HOST_PORT=5433
PGBOUNCER_HOST_PORT=6432
REDIS_HOST_PORT=6379
API_HOST_PORT=8000
# Host-side URLs for make migrate / make test (keep passwords in sync with the above)
DATABASE_URL=postgresql+asyncpg://fss_app:dev-app-change-me@127.0.0.1:6432/fss
MIGRATION_DATABASE_URL=postgresql+asyncpg://fss_owner:dev-owner-change-me@127.0.0.1:5433/fss
```
The Makefile loads `.env` if it exists (`-include .env` + `export`) and passes `--env-file .env` to compose; otherwise it uses shell/CI env. I verified with the same values exported in the shell (no `.env` file on disk). `make dev` does not auto-copy the example (kept it simple; AGENTS.md says to copy it).

### How to run
```
cp .env.example .env
make dev        # postgres, pgbouncer, redis, api; waits for healthchecks
make migrate    # alembic upgrade head as fss_owner, direct to Postgres (port 5433)
make test       # api pytest + web vitest
make lint       # ruff, ruff format --check, mypy --strict, eslint, tsc
make e2e        # web playwright
make down       # keeps the pgdata volume
```
Host port for Postgres is **5433** (5432 is taken by a native Postgres on this machine). Override any host port in `.env`.
GNU make was not installed on this Windows machine; I installed it with `winget install ezwinports.make` (user scope). A new terminal picks up the PATH.

### How tests get a DB
- Local: pytest runs on the host and uses `DATABASE_URL` → `fss_app` @ PgBouncer `127.0.0.1:6432` → compose Postgres. So `make dev` (+ `make migrate`) first. If the DB is down, the DB tests fail (they don't skip).
- CI: Postgres 16.16 service container; the same `01-roles.sh` runs via psql as the bootstrap superuser; `DATABASE_URL` goes straight to Postgres as `fss_app` (no PgBouncer in CI). `make lint-api`, `make migrate`, `make test-api`.
- Tests: `test_health`, `test_health_db`, `test_app_role_is_not_privileged` (asserts current role is not superuser, no BYPASSRLS, no CREATEROLE/CREATEDB, owns no database: guards RULES R1.4).

### Verified results (this machine, 2026-12-22)
- `make dev`: all 4 containers healthy. `curl /health` 200, `curl /health/db` 200 through PgBouncer. Stopping PgBouncer → `/health/db` 503 with generic message; restart → 200.
- Init log: CREATE ROLE ×2, CREATE DATABASE, REVOKE/GRANT, ALTER SCHEMA ran.
- Role check (psql as superuser): `fss_app` super=f, bypassrls=f, createdb=f, createrole=f, inherit=f; `fss_owner` super=f, bypassrls=f. `alembic_version` owner = `fss_owner`; `fss_app` cannot read it; `fss_app` `CREATE TABLE` → `permission denied for schema public`. PgBouncer ini: `pool_mode = transaction`, `auth_type = scram-sha-256`.
- `make migrate`: `Running upgrade -> 0001`. `make test`: api 3 passed; web 43/43 passed. `make lint`: all clean (ruff, format, mypy strict 12 files, eslint, tsc).
- `pnpm --filter web build`: exit 0. `make e2e` was not run locally (not touched by this slice); it is in CI.
- uvicorn reload picks up file edits in the container. `make down` done; no FSS containers left running; volume `fss-lms_pgdata` kept.
- CI workflow was not run (no push); written to mirror the local commands.

### Notes for fss-security
- Roles: `fss_app` LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT; `fss_owner` LOGIN, owns DB `fss` and schema `public`, NOBYPASSRLS (owner still bypasses RLS unless FORCE; the tenancy slice must FORCE RLS).
- Grants: `REVOKE ALL ON DATABASE fss FROM PUBLIC`; `fss_app` gets only CONNECT + `USAGE ON SCHEMA public`. **No default privileges**: each migration must grant table privileges to `fss_app` explicitly (so `audit_log` can be INSERT-only without fighting a default).
- Bootstrap superuser `postgres` exists only for init; app and migrations never use it. Passwords reach psql as `-v` variables (psql quotes them), never interpolated into SQL text.
- PgBouncer: auth file is generated from env with the plain `fss_app` password (needed for scram passthrough); `docker inspect` shows env values. Local only.
- asyncpg + PgBouncer transaction mode: statement cache off, unique prepared-statement names, `NullPool` (PgBouncer pools). Tenant `SET LOCAL` in the next slice is safe with this.
- All host ports bound to 127.0.0.1. Dev passwords are placeholders; `.env` stays gitignored (`.env`, `.env.*`, `!.env.example`).
- API container runs as non-root uid 10001.

### Known gaps
- `.env.example` missing (blocked, see above).
- CI not exercised yet; action versions chosen: checkout@v5, setup-uv@v7, pnpm/action-setup@v4, setup-node@v5.
- CI skips PgBouncer, so the "through PgBouncer" path is only tested locally.
- Redis runs but nothing uses it yet (Arq comes later). No OpenAPI client generation (slice 4).
- `make test-api` needs the stack up; no auto-start.

## Security

_fss-security, 2026-12-22_

### Scope reviewed
Uncommitted changes: `apps/api/**` (app, migrations, tests, Dockerfile, .dockerignore, pyproject/uv.lock), `infra/docker-compose.yml`, `infra/postgres/init/01-roles.sh`, `Makefile`, `.github/workflows/ci.yml`, `.gitattributes`, AGENTS.md Commands section. Stack was not started; I only ran `docker run --rm` on the PgBouncer image to read its entrypoint.

### Checks that passed (evidence)
- **DB roles (R1.4)**: `01-roles.sh:17-20` creates `fss_app` NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT and not an owner; `fss_owner` NOSUPERUSER NOBYPASSRLS. `01-roles.sh:22-29`: DB owned by `fss_owner`, `REVOKE ALL ON DATABASE fss FROM PUBLIC` (removes PUBLIC CONNECT + TEMP), `REVOKE ALL ON SCHEMA public FROM PUBLIC`, `fss_app` gets only CONNECT + USAGE. `tests/test_health.py:24-40` guards superuser/BYPASSRLS/CREATEROLE/CREATEDB/DB ownership in CI.
- **No default privileges**: approved. It fails closed: a migration that forgets a GRANT gives "permission denied", not a leak. It also makes `audit_log` INSERT/SELECT-only easy (R3).
- **Password quoting**: `01-roles.sh:15-19` passes passwords as psql `-v` variables and uses `:'var'` (psql literal-quotes and escapes them). The heredoc is quoted (`<<'SQL'`), so the shell does not expand anything. A password with `'` or `;` cannot inject SQL. With the PG16 default `password_encryption=scram-sha-256`, passwords are stored as SCRAM hashes.
- **PgBouncer**: `auth_type=scram-sha-256`, `pool_mode=transaction`. The generated `[databases]` has only `fss`, and `userlist.txt` has only `fss_app`. `admin_users = postgres` is not in the userlist, so the admin console cannot be reached. Only 127.0.0.1 is published on the host.
- **Secrets**: no real secrets in tracked or new files. CI values (`ci-superuser`, `ci-owner`, `ci-app`) are throwaway values for an ephemeral service container. `git check-ignore` confirms `.env` and `.env.local` are ignored and `.env.example` is allowed. `apps/api/.dockerignore` excludes `.env` and `.env.*`, so they are not baked into the image.
- **Proposed `.env.example`** (Backend section): **safe**. It holds only obvious dev placeholders (`dev-*-change-me`), localhost URLs and no real host, token or key. OK to commit as written.
- **Docker**: all host ports bind to `127.0.0.1` (compose lines 17, 35, 48, 67). The API runs as uid 10001 (`Dockerfile:18-19`). The venv is built as root before `USER app`, so the app user cannot change installed packages.
- **Error responses**: `/health/db` returns a generic 503 (`health.py:9-12`). Connection errors (SQLAlchemyError, plus OSError, which covers refused/timeout) are caught. FastAPI `debug` is off, so other errors return a plain "Internal Server Error" with no traceback.
- **CI**: `permissions: contents: read` at the top level. Uses `pull_request`, not `pull_request_target`, so fork PRs get a read-only token and no secrets. The workflow references no repo secrets.
- **Dependencies**: `uvx pip-audit` on the locked `uv.lock` export (42 packages) found no known vulnerabilities. `pnpm audit` found no known vulnerabilities.

### Findings
No critical or high findings.

| # | Sev | Where | Scenario | Fix | Owner |
|---|---|---|---|---|---|
| S1 | low | `.github/workflows/ci.yml:36,37,52,53,54` | Actions are pinned to moving major tags (`@v5`, `@v7`, `@v4`). A compromised third-party action (e.g. `astral-sh/setup-uv`, `pnpm/action-setup`; compare the tj-actions incident) runs code in CI. Impact is low today because the token is read-only and the workflow has no secrets. It becomes high once deploy secrets or write permissions are added. | Pin every `uses:` to a full commit SHA with a `# vX.Y.Z` comment, and keep them updated with Dependabot (`github-actions` ecosystem). Must be done before any secret or deploy job is added to CI. | fss-backend |
| S2 | low | `.github/workflows/ci.yml:36,52` | `actions/checkout` keeps `GITHUB_TOKEN` in `.git/config` (`persist-credentials` defaults to true). Any later step or dependency script (e.g. a malicious npm postinstall during `pnpm install`) can read it. Read-only today. | Add `with: persist-credentials: false` to both checkout steps. | fss-backend |
| S3 | low | `apps/api/app/core/config.py:13`, `apps/api/app/core/db.py:25` | `database_url` is a plain `str`. If the URL is malformed, SQLAlchemy's `ArgumentError` ("Could not parse SQLAlchemy URL from string '...'") and pydantic validation errors include the full string with the password, and that ends up in tracebacks and logs (R8). | Make it `SecretStr` and call `.get_secret_value()` only when creating the engine. Build the engine at startup (lifespan) so a bad config fails at boot, not inside a request. | fss-backend |
| S4 | low | `Makefile:5-6` | `-include .env` + bare `export` sends every `.env` value (superuser, owner and app passwords) into the environment of every recipe: pnpm, Next.js build, Playwright and any npm lifecycle script. Next.js only inlines `NEXT_PUBLIC_*`, so nothing reaches the bundle today. But a compromised dev dependency can read the DB passwords. Make also parses `.env` as a makefile, so `$`, quotes or `$(shell …)` inside values get make semantics. | Export only what api targets need (e.g. `export DATABASE_URL MIGRATION_DATABASE_URL` on api targets), or have `uv run --env-file ../../.env` read the file. Never name secrets `NEXT_PUBLIC_*`. | fss-backend |
| S5 | low (local only) | `infra/docker-compose.yml:10-12,30,61`; PgBouncer image entrypoint | Plain passwords sit in container env (visible with `docker inspect`). The postgres container keeps `FSS_OWNER_PASSWORD`/`FSS_APP_PASSWORD` after init. PgBouncer writes the plain `fss_app` password to `userlist.txt` (needed for SCRAM passthrough). This is acceptable for the localhost dev stack. **This compose file must never be used for staging or prod.** | Add a header comment "never deploy this file". For prod (Neon/managed), store the userlist as a SCRAM verifier (`SCRAM-SHA-256$...`), not a plain password, and keep secrets in the platform secret store. | fss-backend (comment), later infra slice |
| S6 | low | `infra/docker-compose.yml:45-50` | Redis has no password. Any container on the compose network can read or write it. Nothing uses Redis yet, so there is no impact now. Once Arq queues or sessions/rate-limit counters live there, a foothold in any container could tamper with jobs. | Set `requirepass` (from `.env`) when Redis gets its first consumer. In prod use AUTH + TLS. | fss-backend (when Arq lands) |
| S7 | info | `01-roles.sh` (missing) | `fss_app` can still CONNECT to the `postgres` maintenance DB (PUBLIC default). It only sees catalogs there, so there is no data exposure. | Optional: `REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;` | fss-backend (optional) |
| S8 | info | `apps/api/app/main.py:5`, `Dockerfile:2,4`, compose images | `/docs`, `/redoc` and `/openapi.json` are public by default. Base images are pinned by tag, not by digest. | Before the first non-local deploy, turn off the docs routes in prod (or put them behind super-admin auth) and pin images by digest. | fss-backend (deploy slice) |

### Hard requirements for the next slice (tenancy/RLS). Each would be **critical** if violated
1. **PgBouncer transaction mode**: set tenant context **only** with `SET LOCAL` / `set_config('app.tenant_id', $1, true)` inside the request transaction. A session-level `SET` stays on the pooled server connection and gets served to the next school's request (cross-tenant leak, R1). Add a test that runs two requests for different tenants on the same pooled connection and checks that the second one sees only its own rows and no leftover `app.tenant_id`.
2. The RLS policy must treat a missing or empty `app.tenant_id` as "no rows" (`current_setting('app.tenant_id', true)`, with a NULL/'' guard), never "all rows".
3. Every tenant table: `ENABLE` + `FORCE ROW LEVEL SECURITY`. `fss_owner` owns the tables, and without FORCE the owner bypasses RLS. Grant `fss_app` only the needed verbs per table, plus `USAGE` on sequences.
4. `audit_log` and fee ledger tables: grant `fss_app` only `INSERT, SELECT`. No UPDATE/DELETE/TRUNCATE (R3, R4).
5. Add `ALTER DEFAULT PRIVILEGES FOR ROLE fss_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;` before the first function or trigger lands. Any `SECURITY DEFINER` function must `SET search_path` and be granted explicitly.
6. Extend `test_app_role_is_not_privileged` to assert that `current_user` owns no tables in `public` (an owner silently bypasses non-FORCEd RLS).

### Verdict: **PASS**
No critical or high findings. S1 to S4 are cheap hardening and should go into this slice or the next one; S1 is mandatory before any secret or deploy step enters CI. The tenancy-slice requirements above will be re-checked in that slice's review.

## QA
_fss-qa, 2026-12-22_

**Setup, as a new developer would do it:** Git Bash on Windows. GNU make 4.4.1 was called through its winget folder, because it is not on PATH in this shell yet. There was no `.env` (I am not allowed to create one), so I exported the dev values from the Backend `.env.example` block into the shell. I did not touch the other containers on this machine (omni-*, covis-*).

| # | Check | Result |
|---|---|---|
| 1 | `make dev` | 4 containers healthy in ~16 s. `curl /health` → 200 `{"status":"ok"}`; `curl /health/db` → 200 `{"status":"ok"}` (through PgBouncer) |
| 2 | `make migrate` twice | both exit 0, no error and no second upgrade; `alembic_version` = `0001` |
| 3 | `make test` | api **3 passed** (5 after my addition, below); web **43/43** |
| 3 | `make lint` | ruff "All checks passed!", ruff format "14 files already formatted", mypy "no issues found in 13 source files", eslint clean, tsc clean |
| 4 | Stop pgbouncer | `/health/db` → **503** `{"detail":"database unavailable"}` (no host/user/driver text); `/health` still 200. Start it again → **200** |
| 4b | Extra: stop **postgres** (pgbouncer still up) | `/health/db` **hangs over 60 s** (curl timeout, no answer). After postgres restarts: 503 twice, then 200, so it recovers by itself. See note Q1 |
| 5 | As `fss_app` (direct and through PgBouncer) | `CREATE TABLE` → `permission denied for schema public`; `SELECT * FROM alembic_version` → `permission denied for table alembic_version`. Also denied: `CREATE TEMP TABLE`, `CREATE SCHEMA`. Wrong password via PgBouncer → `SASL authentication failed`; `fss_owner` via PgBouncer → refused (not in userlist). `fss_owner`/`fss_app`: not superuser, no BYPASSRLS |
| 6 | `make e2e` | **89/89 passed** (production build) |
| 7 | `make down` | containers and network removed; volume **`fss-lms_pgdata` kept** |
| 8 | CI path, run locally | Throwaway Postgres 16.16 container (data on tmpfs, so no volume): `sh 01-roles.sh` over TCP as the superuser, as CI does → roles + DB created; `make migrate` → `Running upgrade -> 0001`; `make test-api` → 5 passed with `DATABASE_URL` going straight to Postgres. Container removed afterwards |
| 8 | Read-through of `.github/workflows/ci.yml` | Nothing obviously broken. The api job installs uv, runs `uv sync --frozen`, the roles script (psql is preinstalled on ubuntu runners), `make lint-api`, `make migrate` and `make test-api`. The web job runs `pnpm/action-setup` (reads `packageManager`) before `setup-node` with `cache: pnpm` (right order), then lint, typecheck, unit, build and e2e with chromium. `playwright.config.ts` turns on `forbidOnly` when `CI` is set. I could not check that the action tags (`checkout@v5`, `setup-uv@v7`, `action-setup@v4`, `setup-node@v5`) exist: there is no `gh` CLI here. The first push will show it |

**Test added (gap: the 503 path had no test):** `apps/api/tests/test_health_errors.py`. It makes the DB session fail with a SQLAlchemy `OperationalError` and with a `ConnectionRefusedError`, both carrying host, user and password text. The test asserts 503, the exact generic body, and that none of `fss_app`, `pgbouncer`, `6432` or `secret` appears in the response. It needs no database. ruff, format and mypy are clean.

**Bugs:** none blocking.

**Notes (not blocking)**
- **Q1 (low, fss-backend):** when Postgres is down but PgBouncer is up, `/health/db` hangs until PgBouncer's `query_wait_timeout` (120 s default). A health check should answer fast. Suggest a short timeout on the check (e.g. `asyncio.wait_for(…, 3)` or `connect_args={"timeout": …}` plus `SET LOCAL statement_timeout`), returning the same generic 503. It can go into the next slice.
- **Q2 (info):** PgBouncer logs "no such user: postgres" every 3 s. This comes from its own healthcheck (`pg_isready` defaults to user `postgres`). It is harmless but noisy; `pg_isready -U fss_app` would quiet it.
- `.env.example` is still missing: the permission rules block agents from creating it. **The lead or the owner must create it** from the Backend block before a new developer can follow AGENTS.md.
- Security's S1–S8 (pin actions by SHA, `persist-credentials: false`, `SecretStr` URL, narrower `export` in the Makefile, …) stay open as agreed. S4 is visible in practice: `make e2e` runs pnpm with all the DB passwords in its environment.
- At the end: no FSS containers running, `fss-lms_pgdata` kept, no server on ports 3100/8000/5433/6432.

**Verdict: READY FOR OWNER**

**How the owner can try it**
1. Install Docker Desktop and GNU make (`winget install ezwinports.make`, then open a new terminal). You also need `uv` and `pnpm`.
2. In `D:\FSS_LMS` create a file named `.env` from the example block in this handoff (Backend section, ".env.example"). It only holds local dev passwords.
3. Run `make dev`. After about 20 seconds, open http://127.0.0.1:8000/health and http://127.0.0.1:8000/health/db: both should say `{"status":"ok"}`.
4. Run `make migrate`, then `make test` and `make lint`: everything should pass.
5. Optional: `make e2e` runs the web tests (about 2 minutes).
6. Run `make down` when you are done. Your database data is kept for next time.
