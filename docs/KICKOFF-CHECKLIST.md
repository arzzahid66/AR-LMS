# FSS LMS: Kickoff Checklist

**What you (the owner) need to give before each step.** Phases and milestones are in [PLAN.md](../PLAN.md); locked decisions in [RULES.md](../RULES.md).

Status: 2026-12-22. Tick items `[x]` as you provide them.

---

## Part B: What I need from you

### B1. Before we write code (Phase 0): needed now
- [ ] **Product name / brand** for the platform (used in "Powered by", super-admin console, our domain)
- [ ] **Domain** to buy, e.g. `fsslms.pk` / `.com` (each school becomes `school.<domain>`)
- [ ] **GitHub** account/org for the monorepo (private repo)
- [ ] Confirm **monorepo** structure (apps/api + apps/web) ✅ recommended
- [ ] Your machine: Docker Desktop, Python 3.12, Node 20+, pnpm, uv installed (I can give exact commands)

### B2. Pilot school info (needed by M2)
- [ ] Pilot school name(s), number of branches, approx. students and staff
- [ ] **Class list** as they use it (e.g. Playgroup, Nursery, KG, Grade 1 A/B …) and subjects per class
- [ ] **Their current student data**: Excel/CSV export, or a sample of 10 rows so I can build the importer to match (name, father name, Form-B, CNIC, phone, class, roll no., admission no., DOB, address)
- [ ] Staff list (name, designation, phone, joining date, salary type)
- [ ] Academic session dates (e.g. Apr–Mar or Aug–Jul)
- [ ] Their **admission number format** (or should we generate one?)

### B3. Roles & permissions (needed by M1)
- [ ] Which roles the pilot school actually has (Principal, Vice Principal, Accountant, Clerk, Teacher, Gate staff…)
- [ ] For each role: what they may see/do (I'll give you a ready table to tick)
- [ ] Who may give fee discounts/waivers, and the amount above which principal approval is needed

### B4. Attendance rules (needed by M3)
- [ ] School timings (start/end), "late after" minutes, half-day rule
- [ ] Day-wise only, or also period-wise?
- [ ] Who marks: class teacher only, or any subject teacher?
- [ ] Undo window before parent alerts (default 5 min OK?)
- [ ] Notification wording (English + Urdu) for present / late / absent: I'll draft, you approve

### B5. Fees (most important; needed by M4)
- [ ] **Fee heads** used (tuition, admission, annual, exam, transport, generator, paper fund, …) and frequency of each
- [ ] **Fee amount per class** for the current session
- [ ] **Discount types**: sibling, staff child, scholarship, % or fixed; who approves
- [ ] **Late fee** rule (after how many days, fixed or %)
- [ ] Challan due date and issue date each month
- [ ] **A real challan/voucher photo** they use now (bank copy / school copy / student copy layout, bank name, account no. shown)
- [ ] Family voucher: one challan for all siblings, or one per child?
- [ ] How they handle arrears today (carry forward on next challan?)
- [ ] Receipt format (photo of current receipt)
- [ ] Opening balances: unpaid dues per student at go-live (needed for migration)

### B6. Parent app (needed by M5)
- [ ] Pilot school logo (PNG, square, transparent), colours
- [ ] What parents should see in v1 (default: fees, attendance, announcements)
- [ ] Languages: English + Urdu at launch, or English first?

### B7. Hosting & accounts (needed by M6)
- [ ] Hetzner (or other) account for the VPS; ~€6/month to start
- [ ] Object storage for files/backups (Hetzner Object Storage or Cloudflare R2)
- [ ] Error tracking (Sentry free tier), uptime monitor (free tier)
- [ ] Who handles day-to-day ops (your brother?): I'll write a runbook for him

### B8. Business (anytime before launch)
- [ ] Pricing model: flat PKR 5,000/month vs per-student + setup fee
- [ ] Simple terms of service + privacy notice for schools/parents (student data, photos)
- [ ] Support channel for schools (WhatsApp number / email)

### B9. Phase 2 inputs (later, not blocking)
- [ ] JazzCash / Easypaisa merchant accounts (each school's own, or ours?)
- [ ] Each school's WhatsApp Business (Meta) setup
- [ ] Exam types, grading scale (A+, A, B… with % bands), result card layout photo
- [ ] Salary rules (deductions for late/absent, allowances)
- [ ] Screenshots of the parent app you saw (namaz tracker etc.)

---

## Part C: What I will deliver at each step
| Step | You get |
|---|---|
| Phase 0 | Running dev stack (`make dev`), two demo schools on `school-a.localhost` / `school-b.localhost`, leak test green |
| M1 | Super-admin creates a school; school admin logs in, creates roles and branch-scoped users |
| M2 | Pilot school's real classes, students and staff imported |
| M3 | Teacher marks attendance on phone; parent phone gets the alert |
| M4 | Monthly challans generated, printed and collected; arrears and audit history visible |
| M5 | Dashboard live; parents install the school-branded app |
| M6 | Live on the server with backups; pilot school running |

**Minimum to start Phase 0:** tools from B1 (name, domain and GitHub can follow). Everything else can follow milestone by milestone.
