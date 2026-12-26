# Handoff: M5 parents see attendance and fees

- **Milestone:** M5 (parent app v1)
- **Branch:** feature/m5-parent-views (on develop), worktree `.claude/worktrees/m5-parent`
- **Feature flag:** `parent_portal` (existing, off); each part also needs its module (`attendance`, `fees`)
- **Goal (one line):** a parent opens the phone and sees each child's attendance and fees, and only their own children's.
- **Status:** backend ☑ · security ☑ (API + web) · frontend ☑ · pwa-mobile ☑ · qa ☑ · owner ☐

## Scope (lead, 2026-12-25; docs/PARENT-PORTAL.md 2.2-2.4)
**Parent (role `parent`, only children linked through `student_guardians`; anyone else's child is 404):**
1. **Home per child** (child switcher when there is more than one): today's attendance status, or "not marked yet"; fees due now with the next due date and an overdue mark. A part whose module is off is simply not there.
2. **Attendance:** month view (present, absent, late, leave; days without a mark stay empty, never shown as absent), counts for the month, earlier months of the current session. School timezone. Same numbers as the office report.
3. **Fees:** open and past challans (month, amount, paid, balance, due date, status paid / part paid / unpaid / overdue), challan detail with its lines incl. discount and previous balance, payments with receipt number, date, amount and method; a reversed payment is marked as reversed. Voided challans are not listed. Total due must equal what the office collect page shows.
4. **Challan PDF** of the own child, through the existing PDF route's queue and limits; a parent must not be able to block the office's printing.

**Never shown to a parent:** discount or void reasons (R11.2), staff names or ids, notes meant for the office, other guardians' data, siblings who are not linked, internal ids that are not needed.
**Rules:** read only, no new rights for the role `parent` (it carries no permission); each module keeps its own routes (no imports between modules' internals: the "is this my child" check goes to core). An unlinked or removed child disappears on the next request. Inactive/alumni children: their history stays visible with the status. Lists are paged or bounded; money in paisa from the ledger, no second calculation.

**Out of scope:** online payment, bank slip upload, leave requests, notifications, announcements, receipts as PDF, offline.

## Backend
**Verdict: done, ready for security and frontend.** Read only; no migration, table or permission. Not committed.

**Endpoints** (role `parent`; flag `parent_portal`; prefix `/api/v1/parent/children/{student_id}`; not linked = 404, office user = 403; money in paisa)
- `GET /attendance/today` (module `attendance`) -> `{date, status: P|A|L|LV|HD|null}`
- `GET /attendance?month=YYYY-MM` -> `{month, first_month, last_month, today, days: {"YYYY-MM-DD": status}, totals: {P,A,L,LV,HD}}`; default `last_month`; outside first..last = 422; no current session = 409
- `GET /fees` (module `fees`) -> `{today, due_minor, overdue_minor, next_due_date|null}`
- `GET /challans?page&page_size` (24, max 50) -> `{items: [C], total, page, page_size}`; C = `{id, challan_no, period, issue_date, due_date, total_minor, paid_minor, balance_minor, status: unpaid|partial|paid, overdue}`
- `GET /challans/{id}` -> C + `{items: [{description, amount_minor, is_discount}], previous_balance_minor, previous_balances: [{challan_id, challan_no, period, balance_minor}], payable_minor, payments: [P]}`
- `GET /challans/{id}/pdf` -> PDF; 429 own previous one still running, 503 busy (both `Retry-After`)
- `GET /payments?page&page_size` (20, max 50) -> `{items: [P], total, page, page_size}`; P = `{receipt_no, received_at (UTC), method: cash|bank, amount_minor, reversed}`
- Child list: the existing `GET /api/v1/parent/children`.

**Frontend:** there is no combined home call: show a part only if its module is in `GET /tenant` `modules`. "Overdue" = `overdue` / `overdue_minor > 0`. Show `received_at` in the school's timezone. For a child with status inactive/alumni, do not show "not marked yet".

**Files:** new `core/parents.py` (flag + `MyChild`), `modules/{attendance,fees}/parent.py`, `tests/test_parent_views.py`. Changed: `main.py`; attendance `__init__`, `records` (shared `add_mark`, `school_today`); fees `__init__`, `challans` (`detail_in`), `common` (`live` filter), `payments` (`student_balance`), `pdf_render` (lane); students `__init__`, `parents` (flag from core); `test_modules_flags.py`; `packages/api-client`.

**Choices where the scope left room**
- "Due" is everything owed, not-yet-due included (= collect page). `next_due_date` ignores overdue challans.
- Payments list originals only, marked `reversed`; the reversing entry is not a row. Bank reference, reasons and staff are never returned.
- `previous_balances` are today's open earlier months (= the PDF), not the snapshot taken at issue.
- Attendance counts all the child's marks in the current session, across a section change (the report splits them by section).

**PDF limits:** own lane (1 render thread; 2 places per school, 8 in all, per API process) and 1 at a time per parent, so office lanes are never taken.

**Tests** (own Postgres 16, no PgBouncer): full suite 313 passed, 1 failed, 2 skipped (no Pango on Windows); the failure was the module route guard test not knowing the new `/parent` routes, fixed; rerun with parent views + openapi 21/21. 6 new tests. ruff, format, mypy, client check clean.

**Security, look at:** `core/parents.py`; `detail_in(db, None, id)` relies on the student check after it; no request rate limit on parent reads or repeat PDFs.

**Known gaps:** real PDF rendering of the parent route not run here (same template and renderer as the office). `/parent/children` still needs module `students`; with it off the other parts work but there is no child list. Attendance of earlier sessions is not shown (scope). A full parent queue can take up to about 160 s to drain.
**After security (V2, V4 fixed):** `test_modules_flags.py` now fails a `/parent` route without the flag, or a child route without `require_child` (proved by breaking both, restored);
the attendance and fees parent JSON sends `Cache-Control: no-store` (shapes unchanged; `/parent/children` itself not changed). Affected tests 59/59; ruff, mypy, client check clean.

## Security
**Verdict: PASS for API and web** (0 critical, 0 high; 1 medium for the lead before a public deploy; low: V2 rest, V3, W1). V4 closed. Own Postgres 16 + PgBouncer (transaction mode), Linux image with real WeasyPrint. `[R]` = reproduced, `[C]` = code read only.

**Held under attack**
- **Child access [R], all 7 routes:** unlinked sibling, other school's child, made-up id: 404 with the same body and headers. Second guardian and other branch follow the links only (existing test, rerun). Another child's, another school's, a voided and a made-up challan under an own child (also `/pdf`): one identical 404.
- **Sessions [R]:** token of A on host B 401 (both ways); login disabled or token version raised 401; must-change-password 403; parent role removed 403; guardian unlinked from the login 404, link to the child removed 404 on the next request; suspended school 403. Accountant + parent role: own children only here. A parent on office fee, PDF, report and student routes: 403. Writes: 405.
- **Leaks [R]:** with marked discount, void and reversal reasons, bank reference, staff name and id, sibling names and ids, guardian name and phone: none in any JSON or in the text of the real PDFs. The PDF text equals the office's; its previous balance is this child's only.
- **Money [R]:** discount, void month, part payment, a payment over two months reversed, then a new one: due = collect page = sum of challans; paid per challan = office = its non-reversed payments. Same queries as the office, no second ledger calculation.
- **Guards [R]:** module and flag on every route (existing test, rerun); a parent route with no or the wrong module guard still fails the changed test. Page, page size, ids and month out of bounds: 422.

**PDF lane [R]** (one API process, busy PC; each phase 8 s, so few samples)

| Load | Parent of a 5th school, PDF median | Office PDF median (other / same school) | Office list median |
|---|---|---|---|
| idle | 1.2 s | 1.2 / 1.7 s | 0.2 s |
| one parent, 10 parallel | 2.3 s (one render at a time, rest 429) | 2.0 / 1.6 s | 0.7 s |
| 2 parents of one school | 1.8 s | 1.2 / 1.2 s | 0.3 s |
| 2 parents in each of 4 schools | 7.4 s | 2.3 / 2.3 s | 1.0 s |

- No office PDF was refused; it gets slower only by shared CPU. No connection was idle in a transaction in the samples; about 100 MB for the one extra worker. After 12 aborted requests the places were free again.

**Findings**
- **V1 medium, before a public deploy (lead) [R]: one parent can slow every school with plain reads.** 60 parallel `/fees`: office list 0.2 s -> 6 s, office PDF 1.3 s -> 7 s or more. The older `/parent/children` does the same, so it is not caused by this slice and does not block it. S2 (m2-parent-login) covers sign-in only: widen it to all requests at the edge, generous per address (mobile networks share them), plus a limit per signed-in user.
- **V2 low (fss-backend) [R]: closed as reported, a small rest is open.** The new test catches a `/parent/children/{student_id}/...` route without the flag or without `require_child`. It looks only at that path (`test_modules_flags.py:95`): a made-up `/parent/challans/{challan_id}` without a child check still passes. Fix: any `/parent` path with a `{` needs `require_child`. No such route exists; do it with the next parent route.
- **V3 low (fss-backend) [C + R above]: 2 parents in 4 schools fill the parent lane** (`pdf_render.py:242`, 8 places, 1 thread); further schools' parents get 503 until one is free. Office unaffected. Fine for a pilot; re-check the size before many schools use it at month start.
- **V4 closed [R]:** all 6 parent JSON routes of attendance and fees send `no-store`. `/parent/children` still does not: open with the lead, after the merge.
- **W1 low, usability (fss-frontend) [C]:** if the API refuses a token whose cookie is still there, the way back after the refresh drops `?child` (`api-fees.tsx`, `api-shared.tsx` pass the path only): a challan ends in "Page not found", a list shows the first child, with the name on it. No data problem.

**Web [R]** (copy of the frontend's build of 07:24, newer than all its sources; own API and two schools; page and router-data requests)
- **Who gets in:** signed out, bad token, or token of A with school B: login. Admin and accountant: `/home`. Must-change: `/change-password`. None of these answers held a child's name, challan or receipt.
- **Child from the address:** an unlinked child, another child's challan, another school's child, or an own challan under a sibling: no foreign data; lists fall back to an own child. Link removed and `fees` switched off mid-session: child, menu entry and pages gone on the next request, PDF 403.
- **PDF route:** only two whole UUIDs pass (traversal, tail, newline, repeated value 404); not his 404, accountant 403, POST 405; cross-site and a sister subdomain 403; three at once: one file, two 429. Errors are a bare status; `no-store` and `nosniff` set, file name checked.
- **Caching:** nothing under `/parent` is prerendered, all pages `no-store`. Father, mother, signed out in turn, and 24 mixed parallel requests of two schools: no mix-up.
- **Sent to the browser:** no token, unlinked sibling, guardian data or office reason in HTML or router data. A script in `?child=` stays encoded in the menu links.
- **Office screens:** menu links do not take over `?child=`; `PdfButton` keeps its address and texts [C]. The only server action under `/parent` is sign-out [C].

**Tests:** parent views, parent logins, modules/flags, roles 42/42; fees PDF (real Pango) + guards 27/27; my probes 4/4. Re-check: modules/flags 12/12, parent views 6/6. No dependency changed, so no audit run.
**Not checked:** real browser and phone, layout changes made after that build, token refresh in the web, full suite, OpenAPI freshness (my mount broke that test's path), several API processes, a render stuck until its 20 s limit, timing of the 404s.

## Frontend
**Verdict: done, ready for pwa-mobile.** `apps/api` not touched. Not committed.

**Screens** (role `parent`, API mode; flag `parent_portal`; a part whose module is off has no card, menu entry or route (404))
- `/parent`: child switcher (links, `?child=`), child card, "Attendance today" (module `attendance`; inactive/alumni get only the history link), fees due with overdue amount and next due date (module `fees`). The two calls fail separately.
- `/parent/attendance?child&month`: month calendar, counts for P/A/L/LV/HD, previous/next inside the session; a month outside it goes to the latest one.
- `/parent/fees?child&page&ppage`: due summary, challans, payments (reversed: struck through and said in words), paging.
- `/parent/fees/[challanId]?child`: lines, discount, earlier months, total payable, payments, "Download PDF" through `/parent/fees/pdf` (429/503/timeout: plain text and "Try again").
- Menu: Home, Attendance, Fees, More; it keeps the chosen child. Module `students` off: "Your children cannot be shown". Nothing in browser storage; no money added up in the browser.

**Files:** new `components/parent/{api-shared,api-attendance,api-fees,parent-pdf-button}.tsx`, `attendance-tones.ts`, `lib/parent/views.ts` (+test), the two new fee routes, `e2e-api/37-parent-views-api.spec.ts`. Changed: parent layout and 3 pages, `api-parent-home`, `api-pages`, `lib/parent/data.ts`, `messages/en.ts`; shared: `app-shell` + `nav-links` (`keepParam`), `fee-desk/pdf-button` (generic `PdfDownload`); specs 32 and 34 (switcher is now links; new students-off message).

**Runs** (own stack `fss-m5fe-*`, ports 5612/6512/6612/8612/8613, web 3612; now stopped)
- `tsc --noEmit`, `eslint .` clean; `vitest run` 195/195.
- e2e-api: 37 4/4, 32 4/4, 34 9/9, 22 (office PDF) 6/6, real PDF from the parent route included. Earlier runs had failures from my test setup (spec 37 query; `PLATFORM_URL` not set for 34) and one time-out in 34 while the PC was busy; all pass on rerun.
- Mock e2e `teacher-parent` + `shell`: 47/47.

**Try it:** no seeded parent. As `admin` / `fss-dev-pass-2026` at `/login?school=al-noor`, open a student with fees, create the guardian's parent login, sign in with it. `city-grammar` has `fees` off.
**For pwa-mobile (360px, screenshots in `docs/handoffs/screenshots/m5-parent-views/`):** the menu row with four entries; two or three children with long names; the calendar cells; large amounts in the 3-column challan row; PDF download and "Save the PDF" on a real phone and in the installed app.
**API notes (not blocking):** no field says whether a child has any attendance in the session, so an empty month says so, plus "not in a class this school year" when true; `ParentChallan.status` is typed with `void`, which is never sent. Security V4: the web pages are dynamic per request and the PDF route sends `no-store`.

## PWA / Mobile
**Verdict: PASS** (ready for QA). `apps/api` not touched. Not committed.

**Checked** `/parent`, `/parent/attendance`, `/parent/fees`, `/parent/fees/[challanId]` at 360, 768, 1280: one and several children; long, Urdu and unbroken names; 24 challans, 20 payments, paging; amounts near Rs 40 crore; six-row and empty month; overdue, reversed, discount, previous balances; each module off; failing parts. Extreme data came from a test-only proxy in front of the real API.
- After the fixes: no sideways scroll, no visible link or button under 44px, no money broken across lines, no page errors.
- Chosen child kept through menu, child links, back link. PDF: busy text, "Try again" (44px), button disabled while working, download, "Save the PDF" 328x44.
- Status is in words or letters as well as colour. Screen reader tree: headings, named child nav and arrows, one label per day.
- No child data kept: no service worker, caches, localStorage, sessionStorage or IndexedDB (cookie: school slug only); pages send `no-store`; Back after sign-out shows the login page 3/3.
- Office `/admin` pages (home, fees, students, student, fee student) at 360 and 1280: no overflow, office PDF downloads. `keepParam` adds nothing where not set.

**Fixed (apps/web)**
- Challan rows: large amounts broke mid-figure at 360 ("Rs / 49,999,999.75"); the three amounts now wrap as whole figures (`api-fees.tsx`).
- Slow network: another child, month or page showed no sign of the tap (`loading.tsx` does not rerun). New `components/parent/link-pending.tsx` (`useLinkStatus`) on those links.
- Today in the calendar: ring in the school colour was almost invisible for a light colour; now `ring-foreground`, plus `aria-current="date"`.

**Seen, not changed (not blocking)**
- A long school name is cut with "..." in the shared header at 360 (existing shell, all roles).
- The app has no service worker, so no offline message (existing, offline is out of scope).

**Runs** (stack `fss-m5fe-*`, web 3612): vitest 195/195; `eslint .`, `tsc --noEmit` clean; e2e-api 32 + 37 8/8; mock `teacher-parent` + `shell` 47/47.
**Not tested:** real phone or iOS, installed app (PDF save there), Lighthouse, real RTL layout, offline taps, back-forward cache in a headed browser.
**Screenshots:** `docs/handoffs/screenshots/m5-parent-views/pwa-*.png`.

## QA
**Verdict: READY FOR OWNER** (2026-12-26, merged code `75054d2`, head `0021`). No app code changed by QA.

**Runs** (private stack `fss-qa15-*`, API direct to Postgres)
- API pytest in Linux with PDF tests: 328 passed, 0 failed, 0 skipped. ruff, format, mypy (121 files) clean; `alembic heads` 0021.
- vitest 200/200; eslint, tsc clean; generated client current; mock e2e 89/89.
- API-mode, all 286: first run 281 passed, 2 failed, 3 skipped (29/30 run apart, 12/12). Both failures were test-side, rerun of both files 15/15: final 283 passed, 3 skipped.
  - Spec 14 still expected no "Attendance" link for a parent (old before M5): updated, a parent's link must be `/parent/attendance`.
  - `auth-api` forgot-password needs `API_CONTAINER=<api container>` (my setup).
- Skipped: lockout (`QA_LOCK_EMAIL`), platform-down, API-down (need a stopped service).

**New spec 38 (7/7), class-batch login end to end at 360px**
- Office slips -> first sign-in (no parent page before the change) -> own password -> children, attendance, fees, challan, PDF.
- By hand, Rs 1,000.50 a month less 10% = Rs 900.45; months paid, part paid (99.55), voided, current: due Rs 1,701.35, overdue Rs 800.90 = collect page; reversed Rs 50 marked; voided challan 404 and not listed.
- Attendance: days and counts equal the office report, two months; unmarked days empty; today "not marked", then "Absent" after the save.
- Same phone and names in two schools: two logins, passwords not interchangeable, other child 404, token on the other host 401; `city-grammar` fees off 403. Classmate 404; office routes 403.
- Two children (one Urdu name), alumni child keeps history; attendance off, both off, flag off: hidden and 403. `/parent/children` sends `no-store`.
- Expired temporary password: clear message, no session; new slip works, old dead. Login disabled: next tap goes to sign-in.
- Office parent logins with no current session: "Set a current academic session in School settings first" (seen in a browser, after "Show parents"). Closes the m2-class-parent-logins low.
- `link-pending.tsx`: only a "Loading" mark, no data. `test_modules_flags.py`: any id in a `/parent` path needs the child check (V2 rest closed).

**Findings:** none new in the app; nothing blocks. Still open from Security: V1 medium (one parent's parallel reads slow all schools: rate limit before a public deploy, lead), V3 low. W1 accepted. Low, tests: `QA_PSQL` is a container name in 29/30 and a psql command in 32-38.
**Test note:** spec 38 ages two challans in the database (the API refuses a past due date) and toggles modules, flag and session: throwaway database only.

**Not tested:** real phone, iOS, installed app (PDF save), RTL layout, offline; PgBouncer in this run (Security used it); load; attendance of earlier sessions (out of scope).

**How to try it** (lead first: run this branch, apply `0021` to dev; flag `parent_portal` is already on for Al-Noor in the seed, otherwise turn it on in Super Admin)
1. `http://localhost:3000/login?school=al-noor`, `admin` / `fss-dev-pass-2026` (seed account).
2. Make a parent: Students > Parent logins > pick a class section > Show parents > Make logins > Yes, make them > note one slip's username and password. (One parent only: open the student > the guardian's "Create login".)
3. Sign out, sign in with the slip, set a new password.
4. Home shows today's attendance and fees; open Attendance, then Fees > a challan > Download PDF. Compare the amount with the office collect page of that student.
