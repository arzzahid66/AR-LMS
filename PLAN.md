# PLAN: FSS LMS (working name)

Multi-tenant, white-label school management system + LMS for Pakistani schools, sold as a monthly subscription. Parents, teachers and admins use one installable PWA branded per school.

**Core idea:** everything is configurable and add-on based. From our **Super Admin console** we see all schools, give each school more or fewer services, and roll every new feature out to one pilot school first, then to all (RULES R0, R9).

- Target: ~100 schools in the first phase (most have 1,000–1,500 students); start with 1–2 pilot schools.
- Locked decisions: [RULES.md](RULES.md) · Progress log: [PROGRESS.md](PROGRESS.md)
- Product name and domain: **not decided yet** (placeholder `fsslms`).

Last updated: 2026-12-22

---

## 1. Phases

| Phase | What you get at the end | Time* |
|---|---|---|
| **0: Foundation + clickable UI** | A clickable prototype of the key screens (mock data) to show schools, plus the secure multi-tenant backend foundation | 2–3 weeks |
| **1: MVP** | 1–2 pilot schools run their daily work: students, teacher attendance with parent alerts, fees end to end, dashboard, parent app v1 | ~9 weeks |
| **2: Retention** | Online fees, WhatsApp, diary, exams & result cards, namaz tracker, salaries/expenses, QR attendance | 8–10 weeks |
| **3: Differentiators** | Question bank, LMS, AI quiz/exam generator, online exams from home, AI tutor, face/biometric, shop, school website | 10–12 weeks |

*One developer + AI, full time; estimates.

### UI first or backend first? → Both, in thin slices
- **Phase 0 builds a clickable UI prototype first** (Next.js + mock data) for the screens that matter most: admin dashboard, student registration, teacher attendance (mobile), fee challan + collection, parent home. You see and approve the look and flow before any business logic, and you can show it to pilot schools.
- **We do not build the whole UI before the backend.** Fees, attendance and permissions decide what screens must show; a full UI built blind gets redone.
- From Phase 1, each feature is a **vertical slice**: migration → API → screen → test, done together. The prototype screens are reused and wired to the real API.

---

## 2. Phase 0: Foundation + clickable UI (weeks 1–3)

**0A. Clickable prototype (week 1–2)**
- Next.js app shell, design system (Tailwind + shadcn/ui), white-label theme (logo/colours per school)
- Screens with mock data: login, **super admin: schools list + school detail with module toggles**, admin dashboard, student list + 4-step registration, teacher "mark attendance" (mobile), fee challan generation + counter collection, parent home (child switcher, today's attendance, dues)
- Installable PWA manifest; responsive at 360px
- **You review and approve** → changes are cheap here

**0B. Backend foundation (week 2–3, parallel)**
- Monorepo, docker-compose dev stack (Postgres, PgBouncer, Redis, API, web), Makefile, CI
- Control DB: tenants, tenant_domains, tenant_branding, tenant_modules
- Tenant middleware (host → tenant → `SET LOCAL`), DB roles, RLS helper, audit triggers
- Module registry + feature-flag guard
- **Leak test** in CI (two schools cannot see each other)
- OpenAPI → generated TS client (`packages/api-client`)
- Testing deploy: Vercel (web + API adapter) + Neon free tier (RULES R6 environments)

## 3. Phase 1: MVP (≈ weeks 4–12)

| Milestone | Scope | Demo at the end |
|---|---|---|
| **M1: Auth, roles, branches + Super Admin v1** (1.5 wk) | Login (JWT), first-login password change, OTP/link reset; custom roles + permissions; branch-scoped roles; branches, academic sessions. **Super Admin console v1**: all schools list, create/onboard school, branding, plans, per-school module on/off, feature flags with staged rollout (off → pilot school → all), suspend/reactivate, 2FA | Super admin creates a school and turns a module on for one pilot school only; principal creates a branch-scoped accountant |
| **M2: Academics & people** (2 wk) | Classes, sections, subjects, teacher assignments; 4-step student registration, families/guardians, parent accounts; enrollments per session; CSV import + per-school duplicate review; staff | Pilot school's real data imported |
| **M3: Attendance + alerts** (1 wk) | Teacher app: all Present → tap absentees → Save (offline-capable); office manual; staff manual; notifications queue with undo → Web Push; leave applications | Teacher marks on phone → parent phone gets alert |
| **M4: Fees** (3 wk) | Fee heads, class fee structures, discounts with approval; challans class/student/family-wise; PDF challan; counter collection, receipts, allocations, partial payments, arrears; reversals, History tab, nightly integrity check; fee list, defaulters, collection report | A full monthly fee cycle runs correctly |
| **M5: Dashboard + parent PWA v1** (1 wk) | Admin dashboard (KPIs, fees, attendance, calendar); announcements; parent app: login, child switcher, home, fees, attendance calendar, announcements; school-branded install | Parents install the school's own app |
| **M6: Production + pilot** (1 wk) | VPS with **PostgreSQL installed on the server** (move off Neon testing DB), Caddy wildcard HTTPS, PgBouncer, backups + restore drill, monitoring, Sentry; onboard pilot; run in parallel with their old system for one fee cycle | Live pilot school |

## 4. Phase 2: Retention
Online fees (JazzCash/Easypaisa) + bank screenshot verification by accountant · WhatsApp (school's own Meta API) · teacher–parent chat · daily diary · timetable · exam date sheet, roll slips, marks entry, result cards, academic reports · namaz tracker · syllabus · salaries & slips, staff attendance rules (late fines, sandwich days) · expenses, income, P&L · ID cards with QR → QR attendance · certificates · student & teacher portals.

## 5. Phase 3: Differentiators
Question bank (English/Urdu, approval workflow) + paper maker · LMS (live classes, videos, PDFs, assessments) · **AI quiz/exam generator** · **online exams from home on parent's phone** · **AI tutor chatbot** (per-school usage limits and cost tracking) · face & biometric attendance · school shop POS + inventory · school website builder + online admissions (uses the school's Settings: name, logo, colours, HD images; RULES R5.5) · full Urdu UI · dedicated-DB premium tier.

---

## 6. Repo layout (monorepo)
```
fss-lms/
├─ apps/
│  ├─ api/                  # FastAPI
│  │  ├─ app/core/          # config, security, tenant middleware, db session, module registry
│  │  ├─ app/modules/       # one folder per module (router, schemas, service, models, permissions)
│  │  ├─ app/workers/       # notifications, nightly integrity checks
│  │  ├─ migrations/        # Alembic (RLS + audit triggers)
│  │  └─ tests/             # pytest incl. cross-tenant leak tests
│  └─ web/                  # Next.js PWA: app/(admin) (teacher) (parent) (platform)
├─ packages/api-client/     # generated TS client from OpenAPI
├─ infra/                   # docker-compose, Caddyfile, backup scripts
├─ docs/                    # design docs (see AGENTS.md)
├─ RULES.md  PLAN.md  PROGRESS.md  AGENTS.md  CLAUDE.md
└─ Makefile
```

## 7. Tooling
FastAPI · SQLAlchemy 2 (async) · Pydantic v2 · Alembic · argon2 · PyJWT · Redis + Arq · WeasyPrint (PDFs) · uv · Next.js + TS · Tailwind + shadcn/ui · TanStack Query · react-hook-form + zod · Serwist (PWA) · Web Push (VAPID) · pnpm workspaces · ruff, mypy, eslint, prettier, pytest, Playwright · S3-compatible storage.

## 8. Definition of done (every feature)
- Table: `tenant_id`, RLS policy, composite FKs, audit columns/trigger (RULES R1, R3)
- API: permission check + branch scope + module flag check
- Tests: business rules + cross-tenant test
- UI: works at 360px; strings ready for Urdu
- PROGRESS.md updated
- Passed the agent pipeline in AGENTS.md (backend → frontend → PWA/mobile → security → QA → owner)

## 9. Business notes (estimates, not commitments)
- VPS ~PKR 2,000–2,500/month shared by several schools; backups/domain/misc ~PKR 1,300/month at small scale
- Price idea PKR 5,000/school/month; consider per-student pricing + setup fee
- Main hidden costs: support time and collecting payments
- Ops (daily 5–10 min, monthly updates ~1 h) can be handled by one junior person with a runbook

## 10. Design docs
- [docs/DB-ARCHITECTURE.md](docs/DB-ARCHITECTURE.md): tenancy, RLS, Phase-1 schema, audit & fee integrity
- [docs/erd/index.html](docs/erd/index.html): visual architecture + ERD (also on claude.ai: https://claude.ai/artifact/UntWabq2dcB7yhQkHJnvo1)
- [docs/ATTENDANCE.md](docs/ATTENDANCE.md): methods, rules, parent alerts
- [docs/PARENT-PORTAL.md](docs/PARENT-PORTAL.md): parent screens
- [docs/KICKOFF-CHECKLIST.md](docs/KICKOFF-CHECKLIST.md): what the owner must provide, per milestone
- [docs/reference-portal-feature-analysis.md](docs/reference-portal-feature-analysis.md): competitor feature map
