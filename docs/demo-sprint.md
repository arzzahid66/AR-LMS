# Demo sprint (3 days, owner decision 2026-12-23)

**Goal:** a working demo in 3 days. It shows students, teacher attendance and fees running for one school, and the modules are switched on from the Super Admin console.

**Not a new plan.** Every slice here is the *core* part of a milestone already in [PLAN.md](../PLAN.md). The rules are:
- Tables, APIs and code are the final design from `docs/DB-ARCHITECTURE.md` §6.2–6.5, not throwaway demo code.
- The deferred items below are finished later, inside the same milestone.
- PLAN.md is unchanged.
- All RULES apply:
  - RLS on every tenant table.
  - Fees: `bigint` paisa, insert/reverse only.
  - Audit.
  - Feature flag starts off, switched on for the demo school from the console.
  - Security review on every slice.

| Day | Slice (handoff) | Part of | In the demo slice | Deferred, done later in the same milestone |
|---|---|---|---|---|
| 1 | `m2-academics-core` | M2 | Classes, sections, subjects; students (add/edit/list/search, branch-scoped); guardians/family with phone; enrollment in the current session; basic staff record (name, phone, designation, linked login), so a teacher can be the class teacher of a section | CSV import + duplicate review, 4-step registration wizard, parent accounts, full staff profile, subject teaching assignments |
| 2 | `m3-attendance-core` | M3 | Teacher on phone: class list, "all present", tap the absentees, save (edit same day); office view of today + monthly per-class report | Offline queue, notifications queue + Web Push to parents, staff attendance, leave applications |
| 3 | `m4-fees-core` | M4 | Fee heads, class fee structure, generate the monthly challans for a class, counter collection (full/partial, receipt, allocation), reversal, student fee history, defaulters list | Discounts with approval, PDF challan, family-wise challans, arrears carry rules beyond the basics, nightly integrity check, collection reports |

**Speed rules for this sprint:**
- Each agent runs only its own slice's tests.
- QA runs the full suite once at the end of each day's slice.
- Mock-mode prototype screens stay untouched.
- New screens are API mode.

**Branch:** `feature/m2-academics`, stacked on `feature/m1-auth` (not merged yet). The owner merges M1 first. M2–M4 core then follow as PRs.
