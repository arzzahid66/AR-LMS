# PROGRESS

Running log of what is done, in progress and next. **Newest entry on top.** Update at the end of every working session or finished task.

Format per entry: date · phase/milestone · what changed · decisions · next step.

---

## Current status
- **Phase:** 0A (clickable UI prototype): in progress, slices 1–2 of 4 done
- **Next step:** Phase 0A slice 3 (`0a-admin`): admin dashboard, students + 4-step registration, fee challan + counter collection
- **Blocked on owner:** nothing for Phase 0A. Name/domain can come later. See [docs/KICKOFF-CHECKLIST.md](docs/KICKOFF-CHECKLIST.md) for later inputs.

## Phase checklist
- [ ] Phase 0A: clickable UI prototype approved by owner
- [ ] Phase 0B: backend foundation (tenant middleware, RLS, audit, leak test, CI)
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
