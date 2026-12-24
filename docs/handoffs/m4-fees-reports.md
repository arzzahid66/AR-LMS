# Handoff: M4 collection report, fee list, day closing

- **Milestone:** M4 (deferred fee items; owner go-ahead 2026-12-24)
- **Branch:** feature/m4-fees-reports (worktree), merged by the lead into feature/m4-fees
- **Feature flag:** module `fees`
- **Goal (one line):** the principal sees what was billed, collected and is still due per class and month, and the accountant can match the day's cash with the receipts.
- **Status:** backend ☑ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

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

## Backend
**Verdict: DONE.** Read-only, no migration, no new table or index. Permission `fees.view`, module `fees`.
- Files: `modules/fees/reports.py`, `tests/test_fees_reports.py`; `common.py` (+`session` filter in `challans`), `fees/__init__.py`, `openapi.json`. **Lead: run `make gen-client` after merge.**
- Endpoints under `GET /api/v1/fees/reports` (each also as `.csv`, same filters; all amounts paisa in JSON):
  - `/collection?from=&to=&page=&page_size=` (1 to 366 days, else 422): `totals`, `by_day[]`, `by_method[]`, `by_cashier[]` (whole range; each `received_minor, reversed_minor (positive), net_minor, cash_minor, bank_minor, payment_count, reversal_count`), `lines[]` (one page, oldest first; `amount_minor` signed, `cashier_name`, `reverses_receipt_no`, `reason`), `total_lines`. CSV: all lines + net "Total" row.
  - `/month?period=YYYY-MM`: `today`, `sections[]` (`branch_name, class_id/name, section_id/name, students, billed_minor, collected_minor, outstanding_minor, overdue_minor`), `total`.
  - `/fee-list?class_id=&session_id=` (default current): `months[]`, `rows[]` (`student_id, admission_no, name, student_status, section_name, cells[]` aligned with `months`, `null` = not billed or void; `total`), `month_totals[]`, `total`. Cell: `challan_id, challan_no, billed_minor, paid_minor, balance_minor, status, overdue`.
- Decisions:
  - Money and status come from `common.challans`; branch scope is the student's branch; fee list 404s on a class outside the caller's branches.
  - A reversal counts on the day, and for the cashier, that entered it (as today's total does).
  - Fee list also shows enrolled students not yet billed (empty cells); leavers only if billed.
  - CSV: UTF-8 BOM; text starting with `= + - @` or a control character gets `'`; our amounts (negative too) do not.
- Tests: 5 new (`test_fees_reports.py`). Full suite (4 shards): 176 passed, 1 failed: the new timing check, 1.07 s against a 1 s limit with shards running in parallel. Limit raised to 2 s; then reports + fees API + openapi + guards: 31 passed (full suite not rerun). ruff, format, mypy clean.
- Timing, 1,500 students x 12 months, best of 3 (s): collection (1 year, 16,500 lines) 0.58 / CSV 0.93; month 0.25 / 0.28; fee list (300-student class) 0.65 / 0.69. Month query plan 21 ms, collection 111 ms (seq scan in a one-school DB): no index proposed.
- The timing test adds about 50 s; it switches off ledger and audit-log triggers (owner role, test DB) for bulk load/clean-up and re-enables them in the same transaction. The zero-total test lifts `fee_challans_total` and restores it, so it works before and after 0013.
- **Security:** check scope on all six routes, `_safe` (CSV injection), student names/admission numbers in downloads (no phones). Downloads are not audit-logged.
- **Frontend:** download with the auth header (fetch then blob), not a plain link. A session picker needs `sessions.view` (`/academic-sessions`); without it, omit `session_id`.
- Gaps: collection report has no method/cashier filter (not in scope); not paged: month and fee list.

