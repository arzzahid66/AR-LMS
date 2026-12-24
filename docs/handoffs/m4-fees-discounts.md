# Handoff: M4 discounts with approval + previous balance lines

- **Milestone:** M4 (first of the deferred fee items; owner go-ahead 2026-12-24)
- **Branch:** feature/m4-fees (stacked on feature/m2-academics)
- **Feature flag:** module `fees`
- **Goal (one line):** a school gives a student a discount with a reason and, above its limit, the principal's approval; the next challans carry it, and show unpaid earlier months as linked "previous balance" lines.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-24)
RULES R4 and `docs/DB-ARCHITECTURE.md` §6.5, §6.7 apply. Lead assumptions are marked (A); the owner can overrule them.

**Discounts**
- Table `student_fee_adjustments` (migration 0013, additive): student, fee head, type (percent / fixed amount / full waiver), value, first and last month, mandatory reason, who asked, status (pending / approved / rejected / ended), who decided and when. Money and terms are never edited: a change ends the old row and adds a new one. No DELETE grant; the database enforces the allowed transitions.
- Asking needs the new key `fees.waive` (A: admin, principal, accountant). Approving needs the new key `fees.approve` (A: admin, principal), and never by the person who asked, also in the database.
- Per-school limit in percent of the head's class fee (A: 0 until the school sets it, so everything needs approval; changing it needs `fees.approve` for all branches, audited). At or below the limit: approved at once. A waiver counts as 100%; a fixed amount is compared with the student's current class fee. The check is repeated when a challan is issued: if a changed class fee pushes a fixed discount above the limit, do not silently drop or apply it; choose a safe behaviour and describe it.
- At most one active discount per student, head and month (overlaps refused, also with parallel requests).
- Generating applies approved discounts valid for that month as separate negative challan lines linked to the discount. Exact paisa: percent rounds down to a whole paisa. A challan never goes below zero; a zero-total challan must work everywhere (status paid/nothing due, never overdue, not collectable). Preview shows each student's own total. Issued challans never change: to apply a discount to an unpaid one, void and generate again.
- Existing roles in existing schools get the new keys in the migration, as 0010 did for `fees.reverse`.

**Previous balance lines (R4.5)**
- When a challan is issued, store one line per earlier unpaid challan of the student: source challan and its balance at that moment. They are a printed snapshot, **not** part of `total_minor`, so nothing is counted twice and collection stays oldest challan first. Challan detail returns them and "total payable".

**Frontend (later step):** discounts on the student fee page and in one list with a waiting-for-approval tab; approve/reject with reason; limit setting; preview per student; challan and receipt show discount and previous balance lines.

**Out of scope:** write-off of an issued, partly paid challan (needs its own ledger entry); sibling/staff discount automation; late fees; PDF; reports.

**Tests:** maker = checker refused (API and SQL), limit edges, overlap race, rounding, zero total, void and regenerate, changes after issue, branch scope, other school 404, module off, audit rows, ledger check total − allocations = balance.
