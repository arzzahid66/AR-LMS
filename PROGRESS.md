# PROGRESS

Running log of what is done, in progress and next. **Newest entry on top.** Update at the end of every working session or finished task.

Format per entry: date · phase/milestone · what changed · decisions · next step.

---

## Current status
- **Phase:** 0 (Foundation + clickable UI): not started
- **Next step:** Phase 0A: monorepo skeleton + Next.js app shell + clickable prototype screens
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
