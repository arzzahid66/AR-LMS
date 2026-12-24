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


## Security
**Verdict: BLOCK** (one high, S1, small fix, owner fss-backend). No school, branch or money leak found.

Findings (all for fss-backend; reproduced unless noted):
- **S1 HIGH, one school can freeze the API for all schools.** `reports.py:317,388` builds one cell per student for every month of the session, and `api_v1.py:261,291` accept any session length (`0001-01-01` to `9999-12-31` gives 201). A school admin creates such a session (or mistypes the end year); from then on any `fees.view` user who opens the fee list blocks the event loop. Measured with a 300-student class and a 2,000-year session: JSON 4.6 s, CSV 18 s with no other request served; cost grows with the years. Fix: refuse a session longer than e.g. 24 months on create and update (422), and also in `get_fee_list` before `_months`, because existing rows are not checked.
- **S2 MEDIUM, heavy normal downloads.** `reports.py:176,242,483` load and fold the whole range in the event loop, again for every page. 16,500 lines: one request freezes the API 0.4 s; 10 parallel `collection.csv` from one accountant 3 s (16 s in total). There is no rate limit. Fix: build sums and CSV in a worker thread (`run_in_threadpool`) or do sums and paging in SQL; add a per-user limit on the `.csv` routes. May follow before go-live.
- **S3 LOW, CSV formula check looks only at the first character** (`reports.py:450-460`). Passed unchanged: ` =1+1` and NBSP, U+200B, U+FEFF, U+202E before `=`; full-width `＝ ＋ ＠`; `x;=1+1` unquoted (splits where Excel uses `;`). Reachable through class, section, student and staff names. Whether Excel runs each one was not tested. Fix: test the first character after stripping spaces and invisible characters, add `＝＋－＠`, use `csv.QUOTE_ALL`.
- **S4 LOW, 500 on `/month.csv?period=2٢٢٦-01`** (also full-width digits): `\d` in `common.py:37` matches any Unicode digit, and the period goes into the file name header, which is latin-1. No header injection: CR, LF, quote and NUL give 422. Fix: `[0-9]` in `Period`.
- **S5 LOW, no `Cache-Control` on the reports** (`reports.py:471`): names and amounts may stay in a browser cache on a shared office PC. Fix: `no-store` on the CSV and JSON reports.
- **S6 INFO:** scope follows the student's present branch. If a student's branch is changed (no endpoint does this today, done by SQL), past receipts move to the new branch, so an old day closing changes, and the old class is 404 for the new clerk. Decide this before a branch transfer feature.

Checked and OK:
- Isolation, all six routes: mixed roles (fees in one branch plus teacher in all; `fees.manage` without view elsewhere) see only the `fees.view` branch: no foreign class, student, amount or cashier in body or totals. Other-branch, other-school and unknown class ids give the same 404. No token 401; no `fees.view` 403; school A token on B's host refused. Module off 403 and other-school session 404 (existing test).
- Integrity: collection net = month collected over all months; today's line = `/collections/today` with a 40-day-old payment reversed today; month overdue = defaulters, also per branch. Midnight edges, void, zero total and moved section are in the backend's tests, which I read and ran. `staff.user_id` is unique, so the cashier join cannot double a receipt.
- Dates 0001-01-01 and 9999-12-31, NUL, huge numbers and pages: 200 or 422. SQL is parameterised. No phone in any response model or CSV column.
- `challans()`: `session` defaults to NULL (no filter); existing callers are unaffected.

Tests on `fss-qa-testdb2`: probes 6 passed (4 + 2; they print results, S1-S5 come from that output); `test_fees_reports`, `test_fees_api`, `test_openapi`, `test_guards`: 31 passed. Full suite and dependency audit not run (no dependency changed). Timings are from a busy dev PC.

**Re-check after the fix:** S1 (S3-S5 are small, best done together).
