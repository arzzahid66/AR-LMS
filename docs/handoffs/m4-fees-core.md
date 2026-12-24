# Handoff: M4 core: fee heads, class fees, monthly challans, counter collection, reversal, defaulters

- **Milestone:** M4 (demo sprint day 3; see `docs/demo-sprint.md`)
- **Branch:** feature/m2-academics
- **Feature flag:** module `fees` (off for all schools; on for al-noor in the dev seed)
- **Goal (one line):** the accountant generates a class's monthly challans, collects full or partial fees at the counter with a receipt, can see each student's fee history and the defaulters, and a wrong payment is reversed, never edited.
- **Status:** backend ☑ · security ☐ · frontend ☑ · pwa-mobile ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-24)
- **Final design, not demo code:** `docs/DB-ARCHITECTURE.md` §6.5 and §6.7, RULES R4. All AGENTS.md tenant-table rules apply (RLS, composite keys, audit trigger, leak test). Amounts are `bigint` paisa, never float; the API uses `amount_minor`.
- **Tables:** `fee_heads`, `fee_structures` (session + class + head), `fee_challans` (one student, one month), `fee_challan_items`, `payments`, `payment_allocations`. Leave out `student_fee_adjustments`, `late_fee_rules`, `family_id` on challans, proof uploads.
- **Ledger rules, enforced in the database as well as in code:**
  - The app role gets no DELETE on any fee table, and no UPDATE on challan items, payments or allocations. On challans only the void columns may change, once.
  - Paid, balance and status are computed from allocations, not stored and not settable. There is no "mark as paid".
  - A reversal is a new payment row linked to the original (at most one per payment) with negative allocations and a mandatory reason. Both rows stay visible.
  - Allocations of a payment always add up to its amount; a challan can never be over-paid or go below zero, also with parallel requests.
- **Challans:** generate for a class (or one section) and month from the fee structure: preview first, then create. Items copy the amounts, so a later structure change does not touch issued challans. Running it again adds only the missing students. At most one non-void challan per student and month. Only an unpaid challan can be voided, with a reason. Head frequency: monthly heads every month; other heads only when picked for that run.
- **Collection:** find a student (name, admission no, challan no), see open challans, take a full or partial amount, oldest challan first; methods cash and bank (with reference). More than the balance is refused. Receipt and challan numbers come from a per-school sequence. The request carries an idempotency key, so a double tap or retry gives one payment and the same receipt.
- **Arrears:** no "previous balance" lines yet (deferred). The student page, receipt and challan show earlier unpaid months as a computed total, so nothing is counted twice.
- **Lists:** challans by month/class/status; student fee history (challans, payments, reversals); defaulters (overdue balance per student, months, guardian phone for callers who may see it, total); today's collection total per method.
- **Permissions:** `fees.view|manage`, branch-scoped (out of scope gives 404). Reversing a payment and voiding a challan need a new key `fees.reverse`, given by default to admin and principal, not to the accountant who took the money (lead assumption, owner can overrule). Handle roles of existing schools in the migration.
- **Module boundary:** code in `apps/api/app/modules/fees/`; no imports from other modules' internals.
- **Dates:** school timezone. Overdue means past the due date with a balance.
- **Demo data:** seed for al-noor: heads (tuition, exam, admission), structures for both classes, challans for the last 2 months with a realistic mix of paid, partial and unpaid. The current month is not generated, for the demo. Idempotent, going through the same rules as the app.
- **Frontend (after backend + security):** API mode only; mock screens untouched; follow the look of the mock `/admin/fees*`. Setup (heads, class fees), generate with preview, challan list and detail, collect with receipt (printable page, school branding), student fee history, defaulters, reversal with reason. Rupees on screen, exact paisa underneath.
- **Out of scope:** discounts/waivers, PDF, family challans, late fees, online payments, reminders, nightly integrity job, collection reports, parent view.
- **Tests:** pytest incl. rounding-free totals, partial, multi-challan, over-payment, reversal, double reversal, idempotent retry, parallel collection and parallel generation, void rules, direct SQL UPDATE/DELETE refused as the app role, branch scope, other school 404, module off; a check that total − allocations = balance for every challan. API-mode specs `e2e-api/15-*`. QA runs the full suite once.
- **Carried in for the frontend step:** B2 from `m3-attendance-core.md` (move writes of spec 09 to city-grammar) and B1 (with module `students` off the office "Attendance" link should still open `/admin/attendance`), if small.
## Backend
**Verdict: DONE.** Full API suite 161 passed (4 shards; baseline 150); ruff, format, mypy, `make lint-web` clean. Dev DB migrated (0010) and seeded. Next: security.

**Changed:** `migrations/versions/0010_fees_core.py`, `app/modules/fees/{__init__,common,setup,challans,payments}.py`, `core/permissions.py`, `scripts/seed_dev.py`, `tests/{test_fees_api,test_fees_ledger,conftest}.py`, api-client. Flag: module `fees`.

| Endpoint (under `/api/v1/fees`) | Permission | Notes |
|---|---|---|
| GET `/heads`; POST `/heads`; PATCH `/heads/{id}` | view; manage (all-branches) | `is_active` off instead of delete |
| GET `/structures`; PUT `/structures/{class_id}` | view; manage | current session; PUT replaces the class's list |
| POST `/challans/preview`, `/challans/generate` | manage | `class_id, section_id?, period, due_date, extra_head_ids` |
| GET `/challans`, `/challans/{id}` | view | filters period, class, section, status, overdue, q |
| POST `/challans/{id}/void` | reverse | `reason` |
| GET `/students?q=`, `/students/{id}` | view | search; history, balances, `can_collect/can_reverse` |
| POST `/payments` | manage | `idempotency_key` uuid; 201 new, 200 retry, 409 over balance |
| GET `/payments/{id}`; POST `/payments/{id}/reverse` | view; reverse | receipt; `reason` |
| GET `/defaulters`, `/collections/today` | view | |

**fss_app grants** (no DELETE/TRUNCATE anywhere; forced RLS + audit triggers on all six):
`fee_heads`, `fee_structures` S/I/U; `fee_challans` S/I + UPDATE(voided_at, voided_by, void_reason); `fee_challan_items`, `payments`, `payment_allocations` S/I.
**DB rules (triggers):** total = items; allocations = payment, same sign and student; 0 <= paid <= total under a row lock (read committed required); one exact-mirror reversal; void once, unpaid, with reason; app cannot backdate or choose `received_by`.
**Permission:** `fees.reverse` (admin, and existing principals that hold `fees.manage`; not accountant).

**Test/seed:** `tests/test_fees_*.py`; `APP_ENV=local make seed`: al-noor heads, class fees, challans 2026-10/11 with paid, partial, unpaid; current month not generated. Logins as before (`accountant`, `admin`).

**Frontend must:**
- FIX: `lib/school/actions.ts` (regex `view|manage`) and `lib/school/permissions.ts` drop `fees.reverse`, so saving any role's permissions in the UI removes it from that role.
- Amounts are integer paisa (strict: no decimals or strings). One `idempotency_key` per collect form. Use `overdue` as a flag beside `status`.
**Security, look at:** the 5 trigger functions in 0010, lock order in `payments.py`, student-branch scoping, phone masking.

**Assumptions (owner can overrule):**
- Branch scope follows the student's current branch (challans, payments, today's total); no branch is stored on money rows.
- Guardian phone follows the students rule: full only with `students.manage`, so the accountant sees it masked.
- `fee_challan_items` has no `student_id` (DB design has it for family challans; additive later with them).
- A class amount of 0 means not charged; deleting a class also removes its class fees (FK cascade).
**Known gaps:** no arrears lines (R4.5) or nightly check (R4.6), deferred by scope; receipt balances are as of viewing; defaulters not paged.

## Security
**Verdict: PASS** (0 critical, 0 high, 1 medium, 1 medium for the frontend, 5 low). S1 is a small backend fix, best done before the frontend step.

**Checks:** `pytest tests/test_fees_api.py tests/test_fees_ledger.py tests/test_tenant_isolation.py`: 28 passed (6 + 5 + 17). Own probes, through the API and as raw `fss_app` SQL, on the throwaway DB at 0010. No new dependencies, so no dependency audit was run.

**Findings**
- **S1 medium, fss-backend, `0010_fees_core.py` `fee_challan_guard`:** a paid challan can be voided from a REPEATABLE READ transaction. Probe: snapshot taken, Rs 10 paid through the API, then the raw void committed; the challan was void with 1000 paisa still allocated. The payment only locks the challan row, so the void sees the old sum. The API runs read committed and is not affected, but the "enforced in the database" rule has a hole. Fix: the read-committed check of `payment_allocation_guard` in the UPDATE branch, plus a test. The dev DB is already at 0010, so editing 0010 alone will not reach it (use 0011).
- **S2 medium, fss-frontend, `apps/web/lib/school/actions.ts:162`:** confirms the backend's FIX. The regex drops `fees.reverse`, so saving a role in the UI silently removes it. It fails closed, but must be fixed in the frontend step.
- **S3 low now, fss-backend:** money has no branch of its own. After moving a student by SQL, branch 1's collection for today fell from 252277 to 251000, the 1277 appeared in branch 2, and the branch 1 receipt gave 404. No endpoint changes a student's branch today. Store the branch on payments and challans before one does; a later backfill would guess.
- **S4 low, fss-backend:** a NUL character in `reason`, `q` or `reference` gives 500 instead of 422 (nothing is written).
- **S5 low, fss-backend:** generate does not check that amounts still match the preview. Optional `expected_total_minor`, 409 if different.
- **S6 low, accepted:** raw `fss_app` SQL can rewind `number_sequences` (not audited). Receipt numbers stay unique, but collection then fails with an unhandled IntegrityError.
- **S7 low, lead:** `.env.example` is untracked and I did not read it (denied). Check that it holds only local values before committing. Do not commit `apps/web/pw.manual.tmp.config.ts`.

**Held under attack**
- Ledger: UPDATE, DELETE and TRUNCATE refused; no un-void; payment without allocations, challan without items, over-payment and huge amounts refused. Switching or clearing the tenant before commit, SET CONSTRAINTS, replication role, disabling triggers, temp tables and new functions did not bypass the checks. `received_by` is always the caller.
- API: 0, negative, decimal, string and boolean amounts 422; 4 parallel reversals gave one 201; reversing a reversal 409; paying again after a reversal works; one void against 3 full payments gave one winner, and the ledger added up.
- Idempotency: same key with another amount or student 409, from another branch 404; the same body from another cashier in scope returns the same receipt (200); per school.
- Isolation: forced RLS, composite keys and minimal grants on all six tables; `fss_platform` has none; the 5 new functions are not SECURITY DEFINER, have a fixed search_path and no PUBLIC execute.
- Cascade: deleting a class with sections is refused (409), and challans reference the section, so the cascade reaches only `fee_structures`.
- `fees.reverse`: accountant 403; accountant, branch principal and a custom `roles.manage` role could not grant it. The migration reaches existing schools (admin, principals holding `fees.manage`), by code reading.
- Audit: a reversal is logged with actor and reason. Guardian phone is masked for the accountant and is not searchable. Module off gives 403.
- Seed: refused unless APP_ENV=local; it does not check the database host (as before).

**Frontend note:** a retry after a reversal returns the original receipt (200) with `reversed_by_payment_id` set; show it as reversed.

## Backend (fix S1, S4)
**Verdict: DONE.** Full API suite 164 passed (22+28+47+67); ruff, format, mypy clean; OpenAPI unchanged. Dev DB at 0011.
- S1: `migrations/versions/0011_fee_void_read_committed.py` (with downgrade) makes a void need read committed. The new test fails at 0010 and passes at 0011 (REPEATABLE READ and SERIALIZABLE). Other fee triggers: no same gap found.
- S4: NUL in `reason`, `q`, `reference` and fee head `name` now gives 422 (`fees/common.py` `NoNul`).
- S3, S5, S6 and phone masking not touched.

## Frontend
**Verdict: DONE.** eslint, tsc clean; vitest 112/112 (20 files); `PORT=3210 pnpm --filter web e2e:api 15-fees` 11/11; `09-students` + `06-school-admin` 13/13. Mock e2e and the full suite not run (QA). Next: fss-pwa-mobile.

- **S2 fixed:** role editor has a "Reverse" column and keeps `fees.reverse` (`lib/school/{actions,permissions}.ts`, `permission-matrix.tsx`).
- **Screens (API mode, flag = module `fees`):** `/admin/fees` (today, tasks, challan list), `/setup`, `/generate`, `/challans/[id]` (void), `/collect`, `/receipts/[id]` (print, school name/logo, reversal), `/students/[id]`, `/defaulters`. Menu and Home link for `fees.view`; manage actions need `fees.manage`, reverse/void `fees.reverse`. Mock screens unchanged.
- **Code:** `components/fee-desk/`, `lib/fee-desk/` (typed rupees to paisa without floats; idempotency key per student + amount + method, cleared on success), strings `fd.*`, `print:hidden` on the app shell.
- **Open:** http://al-noor.localhost:3000/login as `accountant` (collect) or `admin` / `principal` (reverse), password `fss-dev-pass-2026`; December stays ungenerated.
- **pwa-mobile, check at 360px:** collect (find, amount, confirm, receipt), printing the receipt from a phone, generate preview, long names on challan and defaulter cards, class fee boxes, role grid (3 columns).
- **Known limits:** keys live in the open form only (after a reload the cashier checks the history); challan list filters have no section; heads need all-branches `fees.manage` (the API refuses others with a message).
- **B2 done:** spec 09 writes only in city-grammar (al-noor read only). Old "Zaramy... Qureshi" rows in al-noor are still there.
- **B1 not done, needs an API change:** with `students` off `/auth/me` drops `academics.manage`, so the web cannot tell office from teacher (e.g. keep it, or send an `office` flag).
- **Test data:** spec 15 switches `fees` on in city-grammar and back off; its classes, challans and payments stay there.
- **Defaulters:** the API refuses a past due date, so city-grammar cannot have overdue rows; spec 15 reads al-noor's seed for that screen.

## PWA / Mobile
**Verdict: PASS.** eslint + tsc clean; `SHOTS=1 PORT=3210 pnpm --filter web e2e:api 15-fees 16-fees-mobile` 15/15.

- **Checked** at 360, 390, 768, 1280: overview, setup, generate + preview, challan (void form opened only), collect (find, amount, confirm), receipt (+ reverse form, reversed), student history, defaulters, role "Reverse" column. No sideways scroll, targets >= 44px, no amount wraps or is cut (Rs 1,234,567.50, long name, 46-char reference).
- **Counter:** amount boxes open the decimal keypad; balance, remaining and Save button are on screen together; A4 print is one page without header, menus or buttons (emulated in Chromium, not on a real phone).
- **Fixed:** long name / reference pushed the receipt and confirm lines sideways or could not wrap (`fee-desk/line.tsx`); "Rs" could wrap away from its number inside sentences (`rupees()`); "Reverse payment" moved away from "Collect another fee"; long page titles and class / head names wrap (`school/bits.tsx`, `setup-page.tsx`); role grid headers no longer touch.
- **Screens (360px):** `docs/handoffs/screens/m4-fees-core/`.
- **Sent back:** nothing.
- **Not covered:** RTL / Urdu strings, Lighthouse, manifest and service worker (no change in this slice); defaulter cards only with al-noor seed names (city-grammar cannot have overdue rows).
- **Test data:** spec 16 writes only in city-grammar: class "Mobile Fees", one student, one fee head and challan; each run adds a payment and its reversal. It switches `fees` on and back off (confirmed off after the last run).

## QA
**Verdict: READY FOR OWNER** (fss-qa, 2026-12-24). No money, ledger or isolation fault. Q1 and Q2 should be fixed before a real school takes fees.

**Runs (final, app code unchanged by QA)**
- eslint, tsc clean; vitest 112/112. pytest not repeated (164 passed, API unchanged).
- `pnpm --filter web e2e` (mock): 89 passed, 0 failed.
- `PORT=3210 pnpm --filter web e2e:api`: 139 passed, 0 failed, 3 skipped (lockout, platform down, API down). Keep-awake request used.
- After: al-noor session 2026-27, no December challans, all 4 sections unmarked today, modules unchanged; city-grammar modules restored (`fees` off). Total - allocations = balance on all 74 (al-noor) and 137 (city-grammar) challans.

**Earlier red runs (not hidden)**
- Full run 1, 4 failed: 08 (old expectation: a fees-only user now has a menu, so `/admin/settings` says "no settings" instead of redirecting; spec updated); 16 (`Month` selector matched spec 17's class names; fixed); 14 (Q4); 15 double tap timed out once, cause not proven (suspect Q4), passed in the 3 runs after it.
- Full runs 2 and 3: 1 failure each, both in my new spec 17 (missing wait; search capped at 20). Fixed.
- A first spec 17 run left city-grammar `fees` on (my teardown bug); restored at once.

**New `e2e-api/17-fees-month-api.spec.ts` (18, city-grammar):** two months issued, arrears, full, two parts, over-payment, reversal and pay again, void and regenerate, reprint, today's total by method, structure change, two cashiers, lost answer, reload, session lost, roles and typed URLs, other school with the same name, second branch, module off/on, ledger check.

**Open bugs**
- **Q1 (medium, fss-frontend):** two cashiers on one student, both press Save for the full balance. One gets a receipt; the other sees "Nothing is due for this student" and no "Nothing was saved", so may think their cash was recorded. The ledger is right (one payment). The refusal refreshes the page and removes the form with its message. Spec 17 asserts today's behaviour; change it with the fix.
- **Q2 (medium, known limitation, fss-frontend):** Save a part payment, connection drops, reload the page, collect the same amount: recorded twice. The cashier sees only the lower balance, with no notice or receipt number (the student history does show it). Way out: principal reverses one. Suggestion: show today's payments on the collect page.
- **Q3 (low, fss-backend/fss-frontend):** fee student search returns 20 matches at most and does not say more exist. With a common name, search by admission or challan number.
- **Q4 (low, fss-backend, from M1):** access tokens are checked with no clock leeway. This PC's API container clock jumps (measured -1.2 s, +2.8 s), and a token just issued got 401. Add a few seconds of leeway in `core/tokens.py`.
- Security S3, S5, S6 and frontend B1 stay open. Before commit: leave out `apps/web/pw.manual.tmp.config.ts`, check `.env.example`.
- Not tested: real phone or printer, Urdu/RTL layout (Urdu names are tested), defaulters for a second school with overdue rows.

**How to try it (Roman Urdu)**
- Chalao: `cd apps/web && API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 FSS_ENV=local pnpm dev -p 3210`, phir `http://localhost:3210/login?school=al-noor`. Password: `DEV_PASSWORD` in `apps/api/scripts/seed_dev.py`.
- Setup (`accountant`): Fees -> Class fees. Fee head add karo, phir class kholo, rupees likho, Save.
- Generate: Fees -> Generate challans. Class, month, due date -> Preview (total check karo) -> Create. December abhi generate nahi hua.
- Collect: Fees -> Collect fee. Naam ya admission no. search karo, amount likho (ya Full), Check payment -> Save.
- Receipt: save ke baad khud khulti hai; "Print receipt". Dobara dekhni ho to student ki fee history se kholo.
- Reversal (`admin` ya `principal`): receipt kholo -> Reverse payment -> reason -> Confirm. Dono entries record mein rehti hain.
- Defaulters: Fees -> Defaulters. al-noor ke October/November wale baqaya students dikhenge.
- Dhyan: al-noor mein bana challan ya payment delete nahi hota, sirf void / reverse. Demo se pehle December generate mat karna.
