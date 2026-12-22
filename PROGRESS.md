# PROGRESS

Where we are and what is next. Keep this file short: **current status + open items + log of the current milestone only.** When a milestone closes, move its log entries to [docs/progress-archive.md](docs/progress-archive.md) (history of Phase 0A/0B is there).

Entry format: date · milestone · what changed · decisions · next step (5 bullets max).

---

## Current status
- **Phase:** 1, M1 (auth, roles, branches + Super Admin v1): in progress
- **Now:** M1 slice 1 `m1-auth`: backend, frontend, pwa-mobile, security PASS. Security mediums M1 (argon2 off the event loop) + M2 (`FOR UPDATE` lockout race) fixed by backend, lint clean, **tests not run yet** (no `.env`, stack can't start). Next: owner creates `.env` → `make dev && make migrate && make test` → security re-check M1/M2 → fss-qa. M3 (per-IP rate limits) + L1–L5 → deploy slice (see handoff)
- **Branch:** `feature/m1-auth` (stacked on `feature/phase-0b-foundation` ← `feature/phase-0a-prototype`; nothing pushed, push needs owner)
- **Blocked on owner:** create root `.env` (needs `JWT_SECRET` ≥ 32 chars, `FSS_APP_PASSWORD`, `FSS_OWNER_PASSWORD`, local values only); without it no API tests/QA can run. Also create `.env.example` at repo root (template in `docs/handoffs/0b-api-skeleton.md`; agents may not write `.env*` files)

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
**Before any non-local deploy:** T1 auth by default (M1 `m1-auth`); C2 school from visited host only + trusted host forwarding (see `docs/handoffs/0b-api-client.md`); C4 close `/docs`, `/redoc`, `/openapi.json` outside local; S1/S2 pin CI actions by SHA + `persist-credentials: false`; S4 narrower Makefile export; SecretStr DB URL; Redis password.

**Owner questions:** product name (placeholder `FSS LMS` in `apps/web/lib/platform.ts`); may accountants register students (now yes); may schools read audit history (now no).

**Later (non-blocking):** delete unused `apps/web/components/area-home.tsx`; `/health/db` timeout when Postgres is down behind PgBouncer; platform audit log for module/flag changes (M1 slice 3); a11y notes in `0a-*` handoffs.

---

## Log (current milestone)

### 2026-12-22: Token-saving setup
- Old log entries → `docs/progress-archive.md`; this file now holds status + open items + current milestone only
- Subagents run on Sonnet (security stays on the main model); agents read only what the task needs; handoff sections capped (see `docs/handoffs/_TEMPLATE.md`)
- Pipeline lite for small changes (AGENTS.md); owner decision recorded in RULES.md

### 2026-12-22: Start M1
- Owner: start next phase; testing deploy (Vercel + Neon) after M1
- Branch `feature/m1-auth`, stacked on `feature/phase-0b-foundation`
- M1 slices: (1) `m1-auth` users + login + password change/reset + auth by default (T1) (2) `m1-roles` custom roles, permissions, branch-scoped user roles, branches + academic sessions (3) `m1-platform-api` platform role/DB access, super admins with TOTP 2FA, platform audit log, schools onboard/branding/plans/modules/flags/suspend (4) `m1-platform-ui` wire the Super Admin console (5) `m1-school-ui` login, users/roles/branches screens
- Defaults until the owner says otherwise: seeded roles per RULES R2.2; reset by email link (dev: link printed in the API log, no real email/SMS provider yet)
