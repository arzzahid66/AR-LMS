# AGENTS.md

Instructions for any AI coding agent (Claude Code, Codex, Cursor, etc.) and any human contributor working in this repo.

## Project
Multi-tenant, white-label school management system + LMS (FastAPI + Next.js PWA + PostgreSQL, monorepo) for Pakistani schools. Each school is a tenant with its own portal, branding and logins. Everything is add-on based: our Super Admin console controls which services each school gets, and every new feature ships behind a flag (off → pilot school → all schools).

## What to read (read only what the task needs; tokens are limited)
1. **[PROGRESS.md](PROGRESS.md)** "Current status": every session.
2. **[RULES.md](RULES.md)**: locked decisions. Read before changing code or design; for a review, read only the sections it names. Never violate or "improve" them without the owner's explicit approval. If a task conflicts with a rule, stop and ask.
3. **[PLAN.md](PLAN.md)**: only when planning a milestone or checking the definition of done.
4. Handoff `docs/handoffs/<task>.md`: the header + the sections your step needs (find them with grep for `^## `), not the whole file unless you are QA.
5. A design doc only when the task touches its area, and only the relevant sections:
   - DB / tenancy / fees / audit → `docs/DB-ARCHITECTURE.md`
   - Attendance → `docs/ATTENDANCE.md`
   - Parent app → `docs/PARENT-PORTAL.md`
   - Feature scope → `docs/reference-portal-feature-analysis.md`

## Coding principles (owner decision 2026-12-22, inspired by Andrej Karpathy's notes on LLM coding)
Every agent and contributor follows these four on every task:
1. **Think before coding**: understand the goal first, state your assumptions, and ask when something is unclear. Don't guess silently. If there are two readings, name both.
2. **Simplicity first**: write the least code that solves the problem. No speculative features, abstractions or config that wasn't asked for. Prefer boring, readable code.
3. **Surgical changes**: touch only what the task needs. No drive-by refactors, renames or reformatting of unrelated code. Clean up only what your own change made unused.
4. **Goal-driven execution**: turn the task into a verifiable goal (a test, a check, a screen that works), loop until it passes, and report the actual result.

**Latest docs first (RULES R10.5):** check the current documentation of a library before writing code against it; AI features use LangChain per its latest docs. Don't trust remembered versions or APIs.

## Work rules
- Work **phase by phase, milestone by milestone** as in PLAN.md. Don't start later-phase features unasked.
- Build features as **vertical slices**: migration → API → UI → tests, in one change.
- Every feature lives in its own **module** (`apps/api/app/modules/<name>/`, matching web routes) and is gated by a per-school feature flag. No imports between modules' internals; use core services/events.
- Every new tenant table: `tenant_id`, RLS policy (enable + force), composite PK/FKs `(tenant_id, id)`, audit columns + trigger. Add it to the leak test.
- Never query school data without the tenant context set; never use a superuser/owner connection in app code.
- Never match, search or de-duplicate across schools; never treat names as unique.
- Money: `bigint` paisa only. Fee records: insert/reverse only, never UPDATE amounts or DELETE.
- Passwords: argon2 only. Never log or return secrets.
- Every new feature ships behind a **feature flag that starts off for all schools**, controllable from the Super Admin console (RULES R9).
- No hard-coded platform branding in school-facing UI; read from tenant branding.
- Migrations are additive (expand → migrate → contract).
- UI must work at 360px width; user-facing strings must be translatable (English now, Urdu later).
- Do not copy the reference portal's UI, text or branding: features only.

## Agent team and pipeline
Specialist subagents live in `.claude/agents/`:

| Agent | Role | Edits code? |
|---|---|---|
| `fss-backend` | API, DB, migrations, RLS, jobs, backend tests | yes (`apps/api`) |
| `fss-frontend` | Next.js screens, forms, branding, API wiring | yes (`apps/web`) |
| `fss-pwa-mobile` | Phone UX at 360px, PWA install/manifest, offline, push, performance | layout/PWA fixes only |
| `fss-security` | Tenant isolation, authZ, money integrity, secrets, deps | no (reports only) |
| `fss-qa` | E2E tests, multi-school and fee edge cases, final report | tests only |

**Pipeline for every slice:**
```
main session (lead) → fss-backend → fss-frontend → fss-pwa-mobile → fss-security → fss-qa → owner
                              ↑______________ SEND BACK / BLOCK ______________|
```
- The **main session is the lead/orchestrator**. It splits the milestone into slices, runs each agent in order and passes the handoff file. Subagents don't call each other directly; they **communicate through the handoff file** `docs/handoffs/<task>.md` (template: `docs/handoffs/_TEMPLATE.md`). Each agent reads it first and appends its own section.
- A **SEND BACK** or **BLOCK** verdict returns the slice to the named agent; after the fix, the later checks run again.
- **Pipeline lite** (owner decision 2026-12-22): docs-only changes need no agents. A small fix (one area, no new table/endpoint/auth/permission/money change) goes to the owning agent → fss-qa. Skip fss-pwa-mobile when no screen changed. Never skip fss-security when auth, permissions, tenancy, money, uploads or a new table/endpoint is touched.
- **Handoff size:** each agent's section is ≤ 40 lines: verdict, files changed, findings, how to test. No pasted logs or full test output (give command + pass/fail counts). Screenshots go in `docs/handoffs/screenshots/<task>/`, linked, not described at length.
- The owner only receives a slice after QA says **READY FOR OWNER**. The lead then updates PROGRESS.md and commits on the milestone branch.
- Phase 0A (UI prototype): backend is skipped; pipeline is frontend → pwa-mobile → qa.

## Git workflow
- Repo: `github.com/arzzahid66/AR-LMS`. **`main` = reviewed, live-ready code only.** Nobody commits feature work directly to `main`.
- One branch per milestone, from `main`: `feature/phase-0a-prototype`, `feature/phase-0b-foundation`, `feature/m1-auth`, … Small fixes: `fix/<short-name>`.
- Commits follow Conventional Commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`, `refactor:`), are small, and each one leaves tests passing.
- **`develop` = all finished code together** (owner decision 2026-12-25). When QA says READY FOR OWNER and the branch is on GitHub, the lead opens a **pull request** to `develop` and merges it.
- A release goes from `develop` to `main` by pull request. **Only the owner merges into `main`.** Production deploys come from `main` (a git tag per release, e.g. `v0.1.0`).
- AI agents don't push or merge without the owner's go-ahead. Standing go-ahead: merging a QA-approved slice into `develop`, never into `main`.

## After every task
- Run lint + tests (commands below once the code exists).
- **Add an entry to PROGRESS.md** (date, milestone, what changed, next step) and tick the checklist.
- If the owner made a new decision, add it to RULES.md with the date.

## Commands
Run from the repo root (Git Bash on Windows needs GNU make, e.g. `winget install ezwinports.make`). Needs Docker, uv, pnpm. Copy `.env.example` to `.env` first (local dev values only; never commit `.env`).

| Command | What it does |
|---|---|
| `make dev` | Start Postgres 16, PgBouncer (transaction mode), Redis and the API (reload) in Docker; API at http://127.0.0.1:8000/health. Web: `pnpm dev` on the host |
| `make down` | Stop the stack (database volume is kept) |
| `make migrate` | Alembic `upgrade head` as the owner role (`MIGRATION_DATABASE_URL`) |
| `make seed` | Dev-only demo schools `al-noor` / `city-grammar` (hosts `<slug>.localhost`), idempotent |
| `make openapi` | Export the API schema to `packages/api-client/openapi.json` (no DB needed; a test fails if it is stale) |
| `make gen-client` | `make openapi` + regenerate the TS client `packages/api-client/src/schema.d.ts` (`make lint` fails if it is stale) |
| `make test` | API pytest (needs `make dev` + `make migrate`) and web unit tests |
| `make lint` | ruff, ruff format check, mypy (strict), eslint, tsc, generated TS client up to date |
| `make e2e` | Web Playwright tests |

Planned: `make gen-client` (OpenAPI → `packages/api-client`).

## Language
The owner discusses in Hindi/Urdu; code, comments, commit messages and docs are in English.
