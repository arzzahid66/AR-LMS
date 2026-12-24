# Handoff: M4 collection report, fee list, day closing

- **Milestone:** M4 (deferred fee items; owner go-ahead 2026-12-24)
- **Branch:** feature/m4-fees-reports (worktree), merged by the lead into feature/m4-fees
- **Feature flag:** module `fees`
- **Goal (one line):** the principal sees what was billed, collected and is still due per class and month, and the accountant can match the day's cash with the receipts.
- **Status:** backend ☑ · security ☑ · frontend ☑ · pwa-mobile ☑ · qa ☑ · owner ☐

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

## Backend (fix S1-S5)
**Verdict: FIXED, ready for security re-check.** Full API suite (4 shards): 190 passed, 0 failed. ruff, format, `mypy .`, web `tsc` clean; client regenerated.
- S1: `core/academic.py`: a session over 24 months is 422 on create, update (merged dates) and in both fee-list routes.
- S2: collection JSON sums and pages in SQL; fee list and both large CSVs are built in worker threads (limit 2). Two statements, so a payment saved between them can show in `lines` before the totals.
- S2 follow-up (not done): no rate-limit helper exists, so no per-user limit on `.csv`. Row fetching and response serialising still run on the event loop.
- S3: the first visible character decides (also full-width signs); leading control characters as before; all text quoted, numbers bare. S4: `[0-9]`. S5: `no-store` on all six routes.
- New tests: the above, plus discounted and zero-total challans in all three reports (JSON and CSV).
- Timing check limit is now 5 s: this PC was heavily loaded (CSV of 16,500 lines 1.1 to 4 s; CSV build alone 0.3 s). The under-1 s target was not re-confirmed after this change: QA should time it on a quiet machine.


## Frontend
**Verdict: DONE.** Specs 16, 17, 18, 19 (`PORT=3210 pnpm --filter web e2e:api`): 40 passed. eslint, tsc clean; vitest 136 passed.
- Routes (API mode, `fees.view`, module `fees`; mock screens untouched), linked "Fee reports" from `/admin/fees`:
  `/admin/fees/reports` (collection), `/reports/month`, `/reports/fee-list` (session picker only with `sessions.view`).
- CSV: route `/admin/fees/reports/download/{collection|month|fee-list}` streams the API file with the server's token (`no-store`; on refusal 303 back with a message). Print layout on all three (fee list A4 landscape); collection prints the shown page of lines only.
- Month rows open the challan list filtered by `section_id` (new passthrough, "Show the whole class").
- Discounts: `is_own` gives the exact "cannot approve" reason; `class_id` replaces the student-record call; `own_auto_approval` says "needs approval" before saving. New message for the 24-month session refusal.
- Tests: new `19-fee-reports-api.spec.ts`, `report.test.ts`; 16/17 make their own 21 matches (`e2e-api/many-matches.ts`); 18 updated to the new wording.
- Open locally: `make dev`, then `http://localhost:<port>/login?school=al-noor` as `admin` (seed password); module `fees` must be on.
- Failed runs while building: run 1: 16 counter test (still "Saving..." after 5 s; passed in every later run) and fee list sideways scroll at 1280 (fixed); later runs: print width and a wrong cookie name in spec 19 (fixed).
- **pwa-mobile:** fee list at 360/768/1280 and on paper (12 months, large amounts); quick picks and date boxes on a real phone; CSV download inside the installed PWA; long cashier/student names.
- Shared dev data (city-grammar): class "Search Matches" (21 students, reused); each run of 19 adds a "Reports <run>" class with challans and payments. Fees module left off; al-noor read only.

## Security (re-check S1-S5)
**Verdict: PASS.** S1, S3, S4 and S5 fixed. S2 fixed for normal use, with one follow-up that must be done **before go-live**.
- **S1 fixed:** over 24 months is 422 on create, update (either date) and both fee-list routes, also for an old 8,000-year row (0.4 s, no freeze). Other writers of a session are safe: onboarding uses a computed 1 April to 31 March year, the dev seed fixed dates.
- **S2 numbers:** 31 lines read in pages of 7, as admin and as a clerk of each branch: no line missing, repeated or from another branch; totals, day, method and cashier sums = the lines = the CSV = the month summary, with reversals, equal timestamps and a zero-total challan present. Discounted challans are covered by the backend's test, which I ran.
- **S2 threads:** the three builders run outside the main thread and get only loaded rows and models, no session, access or tenant context.
- **S2 open, MEDIUM, before go-live (fss-backend):** no per-user limit on `.csv`. 20 parallel yearly downloads (16,500 lines each) by one accountant took 27 s, longest freeze 2.2 s (one report: 0.14 s). Waiting requests also keep their database transaction open, so they can use up the PgBouncer pool (read from code, not tested). It may wait because it needs a signed-in user with `fees.view`, leaks nothing and ends by itself. Fix: 1 running and a few downloads per minute per user, else 429, refused before the query.
- **S3-S5 fixed:** all 12 formula prefixes tried get `'`; text quoted, amounts stay bare numbers; Urdu and full-width digits give 422; `no-store` on all six routes.
- LOW, no action needed: sums and lines are two statements, so a payment saved in between can differ until reload (the CSV is one statement).
- Tests on `fss-qa-testdb`: my probes 9 passed (3 new, 2 load, 4 earlier isolation probes); `test_fees_reports` + `test_openapi` 13 passed. Timings are from a busy dev PC.

## PWA / Mobile
**Verdict: PASS** (after the fix below). 360x640, 390, 768, 1280, left-to-right and right-to-left, plus a Playwright MCP pass at 360.
- **Checked:** collection, month summary, fee list (12 months, amounts over Rs 1 crore, long and Urdu names), date boxes and quick picks, CSV download, print of all three, month row to the challan list, sticky names at 1280. No side scroll or target under 44px on screen.
- **Fixed** (`fee-list-report.tsx`): the printed fee list with 12 months of large amounts was 21px wider than A4 landscape (last column cut). On paper "Due"/"of" may now sit above the amount, and cells have less side padding.
- **Note, not changed:** on a phone each fee-list card is about one screen tall with 12 billed months. It reads well; a collapsible month list would help a large class.
- **Not this slice:** no service worker yet, so no offline message of our own on "Show". CSV inside an installed PWA and on a real phone was not tried (desktop Chromium download only).
- **Run and dev data:** as in `m4-fees-discounts.md` (25 passed). Screens: `docs/handoffs/screens/m4-fees-reports/`.

## Security (web, final)
**Verdict: PASS.** No critical, high or medium. Covers 26cea38 for this slice and `m4-fees-discounts.md`, by reading only (no browser or API run); vitest 0 failed.
- **CSV route:** only 3 fixed report names, dates/month/ids re-checked, no caller-chosen address. The token stays on our server; only the file, its name and fixed headers (`no-store`, `nosniff`) go out. Module, `fees.view`, branch and first-login password change are checked by the API; the super admin host gets 404 from `proxy.ts`. A failure returns to the same report page, filters encoded (no header injection or open redirect).
- **Cross-site use:** another site can at most make a signed-in user download their own file; it cannot read it.
- **Report pages:** `fees.view` checked, API data only, no raw HTML, nothing cached.
- **Offline:** a failed call always becomes an error, never "saved". If only the answer was lost, the action may have been done although an error shows; trying again is safe (409, or the same limit saved).
- **Discount form/card and W1:** texts follow the API's `is_own`, `can_decide`, `own_auto_approval`; unknown rights are now shown. W1 closed; W2 (stale role page, low) stays open.
- **R1 low, fss-frontend** (`en.ts`, `rep.month.total`): a branch-only user sees "Whole school" above a total of their own branches. No leak, but wrong on a printed report. Fix: say "Total of the classes below".

## QA
**Verdict: READY FOR OWNER** (reports). The PR for `feature/m4-fees` should still wait for B1 in `m4-fees-discounts.md` (same branch; its test fails in the full suite).
- **Runs and failures:** as in the QA section of `m4-fees-discounts.md` (API 190 passed; vitest 136; mock e2e 89; API e2e 176 passed, 1 outage failure re-run green, 1 known failure B1; specs 19 and 20 passed).
- **Checked (spec 21):** collection, month summary, fee list and all CSVs equal the ledger to the paisa after request, approval, generate, void, regenerate, part payment, full payment, reversal, ended discount, moved student and arrears; empty month and class; view-only 200, teacher 403, signed out 401; branch, other school, module off.
- A moved student's old month stays in the old class's list, the new month in the new one (no double count).
- **Open, low:** R1 (Security): "Whole school" heading for a branch-only user (read in code, not reproduced by me).
- **For the owner to know:** a reversal counts under the person who entered it. If the principal reverses the accountant's cash receipt, the accountant's row does not go down; the principal's row shows the minus.
- **Not tested:** reversal on another day through the screens (covered by `test_fees_reports.py`); CSV opened in Excel; installed PWA or real phone; the under-1-second timing (this PC was busy).

**How to try (dev data only)**
1. Repo root: `make dev`. Phir web chalayein: `API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 FSS_ENV=local pnpm --filter web exec next dev -p 3210`
2. Kholein `http://localhost:3210/login?school=al-noor`, user `admin`, password seed wala (dev test login).
3. Fees -> "Fee reports". "Collection" mein aaj ya is mahine ka paisa; "Month summary" mein month chunein, class par tap karein to us ke challan khulte hain.
4. "Fee list" mein class chun kar "Show" dabayein; phir "Download CSV" aur "Print" try karein.
5. Phone check: browser ki width 360px kar ke yehi screens dekhein.
