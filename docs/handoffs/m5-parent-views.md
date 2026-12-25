# Handoff: M5 parents see attendance and fees

- **Milestone:** M5 (parent app v1)
- **Branch:** feature/m5-parent-views (on develop), worktree `.claude/worktrees/m5-parent`
- **Feature flag:** `parent_portal` (existing, off); each part also needs its module (`attendance`, `fees`)
- **Goal (one line):** a parent opens the phone and sees each child's attendance and fees, and only their own children's.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-25; docs/PARENT-PORTAL.md 2.2-2.4)
**Parent (role `parent`, only children linked through `student_guardians`; anyone else's child is 404):**
1. **Home per child** (child switcher when there is more than one): today's attendance status, or "not marked yet"; fees due now with the next due date and an overdue mark. A part whose module is off is simply not there.
2. **Attendance:** month view (present, absent, late, leave; days without a mark stay empty, never shown as absent), counts for the month, earlier months of the current session. School timezone. Same numbers as the office report.
3. **Fees:** open and past challans (month, amount, paid, balance, due date, status paid / part paid / unpaid / overdue), challan detail with its lines incl. discount and previous balance, payments with receipt number, date, amount and method; a reversed payment is marked as reversed. Voided challans are not listed. Total due must equal what the office collect page shows.
4. **Challan PDF** of the own child, through the existing PDF route's queue and limits; a parent must not be able to block the office's printing.

**Never shown to a parent:** discount or void reasons (R11.2), staff names or ids, notes meant for the office, other guardians' data, siblings who are not linked, internal ids that are not needed.
**Rules:** read only, no new rights for the role `parent` (it carries no permission); each module keeps its own routes (no imports between modules' internals: the "is this my child" check goes to core). An unlinked or removed child disappears on the next request. Inactive/alumni children: their history stays visible with the status. Lists are paged or bounded; money in paisa from the ledger, no second calculation.

**Out of scope:** online payment, bank slip upload, leave requests, notifications, announcements, receipts as PDF, offline.
