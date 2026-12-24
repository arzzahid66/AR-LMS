# Handoff: M4 collection report, fee list, day closing

- **Milestone:** M4 (deferred fee items; owner go-ahead 2026-12-24)
- **Branch:** feature/m4-fees-reports (worktree), merged by the lead into feature/m4-fees
- **Feature flag:** module `fees`
- **Goal (one line):** the principal sees what was billed, collected and is still due per class and month, and the accountant can match the day's cash with the receipts.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-24)
Read-only; no new table, no migration. RULES R4 apply: every number is computed from challans, payments and allocations, in paisa.

1. **Collection report** for a date range (school timezone, max 366 days): receipts and reversals as separate lines, totals per day, method and cashier; net = received − reversed. The lines are paged, the totals cover the whole range.
2. **Month summary** for a month: per class and section: students billed, billed, collected so far, outstanding, overdue; school total. Void challans excluded. Section as stored on the challan.
3. **Fee list** for a class and session: one row per student, one cell per month (billed, paid, balance, status), totals per row and column. Students who left still show if they were billed.
4. **CSV download** for each of the three, same filters, amounts as rupees with two decimals, UTF-8 with BOM (Urdu names in Excel), cells that start with `= + - @` or a control character neutralised, except our own numbers.
- Permission `fees.view`, branch-scoped (outside scope: 404 or left out, as elsewhere in the module). No phone numbers.
- Same definition of "overdue", "today" and "balance" as `fees/common.py`: reuse it, don't copy it. The three reports must agree with each other and with the existing today's total and defaulters.
- Sizes: a school with 1,500 students and a year of challans answers in under a second on the test DB; check the query plans.

**Note:** `m4-fees-discounts` runs in parallel and adds negative challan lines and zero-total challans. Reports read `total_minor` from the challan, so they must be right for a zero total too.

**Out of scope:** charts, dashboard, PDF, expenses.
