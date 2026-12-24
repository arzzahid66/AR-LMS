# Handoff: M4 discounts with approval + previous balance lines

- **Milestone:** M4 (first of the deferred fee items; owner go-ahead 2026-12-24)
- **Branch:** feature/m4-fees (stacked on feature/m2-academics)
- **Feature flag:** module `fees`
- **Goal (one line):** a school gives a student a discount with a reason and, above its limit, the principal's approval; the next challans carry it, and show unpaid earlier months as linked "previous balance" lines.
- **Status:** backend ☑ · security ☑ · frontend ☑ · pwa-mobile ☑ · qa ☑ · owner ☐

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

## Backend
**Verdict: DONE.** Full API suite 179 passed, 0 failed (4 shards: 22+32+48+77); ruff, format, mypy clean; web tsc and eslint pass with the new client. Migration 0013 up/down/up on seeded fee data: rows unchanged. Dev DB at 0013.

**Changed:** `migrations/versions/0013_fee_discounts.py`, `modules/fees/discounts.py` (new), `fees/{challans,common,__init__}.py`, `core/permissions.py`, `scripts/seed_dev.py`, `tests/test_fees_discounts.py` (7), `tests/{conftest,test_fees_api,test_tenant_isolation}.py`, api-client, DB-ARCHITECTURE §6.5. `payments.py` untouched. Flag: module `fees`.

**Tables:** new `fee_settings`, `student_fee_adjustments`, `fee_challan_previous` (forced RLS, composite keys, audit, no DELETE); `fee_challan_items.adjustment_id`; challan total now `>= 0`.

| `/api/v1/fees` | Permission | Notes |
|---|---|---|
| GET `/discounts?status&student_id&page` | fees.view | `pending_count`, `can_decide`, `can_end`, `held` |
| POST `/discounts` | fees.waive | percent 1-100 / fixed paisa / waiver (no value); 201 approved or pending; 409 overlap |
| POST `/discounts/{id}/approve`, `/reject` | fees.approve | `reason`; own request 403; not pending 409 |
| POST `/discounts/{id}/end` | fees.waive | `reason`; also withdraws a pending one |
| GET / PUT `/discount-settings` | view / fees.approve all branches | `limit_pct` 0-100, default 0 |

Challans: preview students have `discounts`, `total_minor`, `held_heads`, state `held`; preview and generate have `held_count`; detail items have `adjustment_id`, plus `previous_balances`, `total_payable_minor`.
**Permissions:** `fees.waive` (admin, principal, accountant), `fees.approve` (admin, principal); existing system roles updated by 0013.

**Decisions (money)**
- Fixed discount approved automatically and now above the limit (class fee changed, or limit lowered): that student gets **no challan** (`held`), others are issued. End it, ask again, another person approves, generate again.
- Fixed discount approved by a person: still applied after a fee change, never more than the line. Percent and waiver: never held.
- Zero total: status `paid`, balance 0, not overdue, not collectable; can be voided to regenerate.
- `previous_balances` is the snapshot at issue (earlier months only); `total_payable_minor` = total + these. Live figure stays `previous_balance_minor`.

**How to try:** `make migrate`; al-noor has one approved 10% sibling discount and one pending 50% (tuition, from 2026-12). `accountant` asks, `admin` approves; generate December.
**Frontend must:** FIX `lib/school/actions.ts` (regex) and `permissions.ts` for `waive`/`approve`, else saving a role in the UI removes them. Show `held`, discount lines, previous balances; offer void on zero-total (`paid`) challans.
**Security, look at:** 3 triggers + `fee_discount_within_limit` in 0013 (app-executable, invoker rights, added to the leak test allow-list); `created_at = now()` as "same transaction"; holder of fees.approve can raise the limit and then auto-approve their own request (audited, allowed by scope).
**Known gaps:** pending discounts do not block or flag generation; the DB does not force a challan to carry every discount or previous line; no parallel test for end/payment against generate (row locks only); a school with one `fees.approve` user cannot approve that user's requests.

## Security
**Verdict: PASS** (backend only; no critical or high). One medium (S1) should be fixed, or accepted by the owner, before the PR. Re-check S1-S3 after a fix; the web part still needs its own review.

**Ran** (throwaway DB, port 5544): `pytest tests/test_fees_discounts.py tests/test_fees_api.py tests/test_tenant_isolation.py` 32 passed, 0 failed; 6 own probes (raw SQL as `fss_app`, races, roles, limit) all completed; 0012 -> 0013 on two schools with edited roles. No dependency changed; `pip-audit` is not installed, so no audit was run.

**Findings**
- **S1 medium, fss-backend. Self-approval through the limit** (`discounts.py:266`, `0013:247`). Confirmed: a principal with the limit at 0 is refused on their own waiver (403), then sets the limit to 100, asks again (approved at once), sets it back to 0 and generates: challan total 0. Nothing ever waits for approval, `decided_by` is empty, and waivers/percent are not held after the limit drops. Only the audit log shows it.
  - R4.4: the letter holds (the approver role sets the limit), but it breaks this scope's "never by the person who asked".
  - Smallest fix: no automatic approval when the requester is the last person who changed the limit (`fee_settings.updated_by`). Add it to the trigger's insert check and to the `CASE` in `create_discount`, plus a test. Effect: whoever set the limit always needs a second approver for their own requests.
- **S2 low, fss-backend. 500 when fees change during a run** (`challans.py:289`). Confirmed: the class fee was lowered after the plan was read; the line trigger refused a fixed discount, the error was not handled and the class's whole run rolled back. No wrong money. By code reading, lowering the limit mid-run does the same. Fix: turn the `fee_discount:` database error into 409 "fees changed, try again".
- **S3 low, fss-backend. Discount line without its charge** (`0013:320`). `least(value, NULL)` returns the value. Confirmed by raw SQL only: a fixed Rs 900 tuition discount was accepted on a challan with only an exam charge, and also before a 1-paisa tuition charge. The API always writes charges first. Fix: also refuse when `charge IS NULL`.
- **S4 low, fss-frontend. Stale "total payable"** (`challans.py:442`). Confirmed: after voiding the earlier challan, the later one still says 5,000 payable while 2,500 is owed. Over-collection is refused (409). Fix: label the stored lines "at issue" and show the live `previous_balance_minor` next to them.
- **Info, owner.** Anyone with `fees.view` in the branch reads the reason (may be a family hardship) and staff names. Teachers and parents get 403. Admin and principal also hold `users.manage`, so they could create a second account to approve; audited, not fixable here.

**Held up**
- Maker-checker: own approve/reject 403, also with a second role; no user set, changed requester, repeatable read and decide-plus-end in one update refused in SQL; other transitions and term edits checked by the suite and by reading the trigger. `fss_app` sets `app.user_id` itself, so the database trusts the API for identity (existing design).
- Accountant raises the class fee, gets a fixed discount approved, restores the fee: the student is held, no challan.
- Races: 7 rounds end vs generate (always full or exact discounted total), 8 rounds payments vs generate (previous lines exact), 6 rounds approve/reject/end (one decision wins; no deadlock). Overlap race covered by the suite.
- Money: percent rounds down, never below zero; negative charge, empty zero-total challan, line added later and payment on a zero-total challan refused; void and regenerate work; ledger check passes.
- Tenancy: forced RLS on the 3 tables, no DELETE grant, composite keys refuse school B's student and head, `fss_platform` has no access. `fee_discount_within_limit` has invoker rights and returns false for school B ids, so the guard-test change is fine.
- Permissions: a role manager without `fees.approve` cannot grant it or create a role with it; a branch principal cannot set the limit (403) or reach another branch (404). Migration: admin both; principal both and accountant `fees.waive` only if they still had `fees.manage`; custom roles unchanged.
- Previous lines: after a branch move the old branch gets 404, the new branch sees them.

**Not checked:** `.env.example` (untracked, not opened: denied by rule); check it holds only local dev values before committing.

## Frontend
**Verdict: DONE** (API mode only; flag: module `fees`). eslint, tsc clean; vitest 128 passed, 0 failed.

**Screens**
- `/admin/fees/discounts` (new; button on Fees, with waiting count for `fees.approve`): tabs waiting / active / all, approve, reject, end or withdraw with a reason, school limit (form only for all-branch approvers).
- Student fee page: the student's discounts; "Ask for a discount" (`fees.waive`) shows class fee, amount off, to pay, and at once / approval.
- Generate preview: per-student total and discount lines, held students with reason and link; result shows held count.
- Challan: printable slip; discount lines; "This month's total"; "Previous balance when this challan was issued"; live "Total payable now" (balance + earlier unpaid now), one line if they changed (S4). Zero total: "Nothing to pay", no collect, void allowed.
- Receipt: discount lines and month total after discount under each month paid.
- Role editor: View / Manage columns, every other key in "Other rights" (unknown keys too); granted keys not in the catalog are sent back unchanged.
- S1: hint says "Normally applies at once ... if you changed that limit yourself, it waits"; the saved status comes from the API.

**API gaps (not changed)**
- No `requested_by` / `is_own` on `Discount`: the "cannot approve" note names both reasons (own request, branch).
- No pre-save "would this need approval" answer; the hint is computed from the limit.
- Receipt has no discount lines: the page reads each paid challan.
- `StudentFees` has no `class_id`: the form reads `/students/{id}` (without `students.view` the class fee is not shown).
- Receipt has no "total payable"; it keeps "Still owed (as of today)".

**E2e** (port 3210): 08 3/3; 15 12/12; 18 8/8; 16 + 17 27/27 on the last run.
- Earlier runs: 18 failed once (nested receipt lines; also left city-grammar fees on, restored by hand), both fixed. 16/17 "more than 20 matches" failed twice for lack of city-grammar students with an "a"; passed once runs had added enough (a fresh DB would fail again).

**Dev data:** city-grammar has new classes, students, challans, payments and discounts; limit back to 0; fees off. Spec 08 adds its role and user in al-noor. Seeded discounts untouched.

**Try:** al-noor `accountant` asks from a student page; `admin` approves at `/admin/fees/discounts`.
**For fss-pwa-mobile:** student page form, discounts list, generate preview, challan print at 360px.

## Backend (fix S1-S3)
**Verdict: DONE.** Full API suite 182 passed, 0 failed (4 shards: 22+32+48+80); ruff, format, mypy, web tsc clean. 0014 up/down/up on data: rows unchanged. Dev DB at 0014, rows unchanged.
- `migrations/versions/0014_fee_discount_fixes.py`, `fees/{discounts,challans,payments}.py`, `tests/test_fees_discounts.py` (+3), api-client.
- S1: whoever last changed the limit gets `pending` (trigger and `create_discount`); an update with the same value is skipped, so `fee_settings.updated_by` keeps who set it. No limit row works as before.
- S2: a fee or limit change under a running generate or ask gives 409 "fees changed, try again"; nothing written.
- S3: a discount line without its head's charge line is refused.
- Additive: `Discount.is_own`, `StudentFees.class_id`, `DiscountSettings.own_auto_approval` (false when the limit is 0 or the caller set it).
- Frontend can now use those three. e2e 18 not re-run: a user who set the limit no longer gets instant approval.
- Unchanged: discounts approved before 0014 stay approved; a second account or a colleague can still be used (audited).


## Security (re-check S1-S3 + web)
**Verdict: PASS.** S1-S4 closed; no critical, high or medium open. Web reviewed as committed in 54c1381, by reading the code (no browser run); discount screen edits made after it are not covered.
- **Ran** (own container, code of 2420366, since a merge was open): discounts, fees API, tenant isolation and roles tests 49 passed, 0 failed; 4 own probes passed; vitest `lib/fee-desk lib/school` 38 passed; `pnpm audit --prod` clean.
- **S1 closed.** Whoever set the limit gets `pending` and 403 on approving it; also by raw SQL, after someone else saves the same value, and in 8 parallel "raise + ask" runs. Another person's request within the limit is still automatic. Left: a colleague or a second account (audited).
- **S2 closed.** Class fee or limit lowered during a run: 409, no challan, line or number used; the next run holds that student.
- **S3 closed.** Fixed, percent and waiver lines without their charge, or before it, are refused; charge first works.
- **S4 closed.** Stored lines are labelled as at issue; "Total payable now" is the live figure, with a note when they differ.
- **Server actions:** API mode only, ids, decision and tab checked, no open redirect, no HTML injection; the API decides permission, branch and module.
- **Role editor, no escalation:** the API compares what changed. Someone without `fees.approve` can save a role that already has it, but adding or removing it is 403; a key the API does not know is 422.
- **W1 low, fss-frontend** (`permission-matrix.tsx:74`): kept unknown keys are sent as hidden inputs, so a person could save a right they never saw. Not reachable now (the API returns only catalog keys). Fix: show them as read-only text.
- **W2 low, fss-backend, older than this slice** (`iam.py`, `set_role_permissions`): the form sends the full list, so a stale page puts back a right another admin just removed (confirmed at API level; the saver must hold it; audited). Fix: send the loaded list too and answer 409 if it changed.
- **Info, owner:** `fees.view` holders see discount reasons, decision notes and staff names of their branches only; not on the printed challan. Accept, or show reasons only with `fees.waive` / `fees.approve`.

## PWA / Mobile
**Verdict: PASS** (after the fixes below). 360x640, 390, 768, 1280, left-to-right and right-to-left, plus a Playwright MCP pass at 360.
- **Checked:** ask form, list tabs, approve/reject/end, school limit, generate preview with a held student, challan (discount + 11 previous lines) and receipt on screen and on A4 (one page each), role editor. No side scroll or target under 44px.
- **Fixed** (`components/fee-desk/`, `lib/fee-desk/offline.ts` new):
  - Student page: after "Approve" the card kept the approval box open on an already approved discount (`DiscountDecision` now keyed by status).
  - Dropped connection on approve/reject/end or "Save limit" replaced the page with the error screen and lost the text; now an inline message, text kept.
  - Ask form: focus goes into the form, back to the button on cancel/save, and to the first mistake (it was above the fold, unseen). Cancel in the reason box returns focus too.
- **Role editor** (lead's `permission-matrix.tsx` edit, not touched by me): fine on a phone; the read-only "unshown" keys wrap. Minor, later: `text-left` in the table headers should be `text-start` for Urdu.
- **Not this slice:** there is no service worker yet, so opening a page or "Show" with no connection gives the browser's own offline page. The void-challan reason form was not tried offline.
- **Run:** `PORT=3210 pnpm --filter web e2e:api 16-fees 18-fee 19-fee 20-fee`: 25 passed; eslint, tsc clean; vitest 136 passed. New `20-fee-screens-mobile.spec.ts` (6 tests).
- **Failed runs while working:** spec 20 failed 4 times (test data outside the session and a wrong message filter; the focus defects above; print width, see reports).
- **Screens:** `docs/handoffs/screens/m4-fees-discounts/`.
- **Dev data (city-grammar):** class "Mobile Screens" (2 students, challans for the session, 1 payment, discounts, 1 voided challan), heads "Screens ..."; specs 16/18/19 added their usual rows. Limit restored, fees off. al-noor only read.

## QA
**Verdict: SEND BACK** to fss-frontend (one reproducible failing test, B1; small fix). Money, permissions and isolation: no defect found.
- **Added** `apps/web/e2e-api/21-fees-final-api.spec.ts` (12 tests): request -> approval -> generate -> void/regenerate -> part pay -> reversal -> ended discount + moved student -> arrears, with ledger = collection = month summary = fee list = CSVs to the paisa after every step; two approvers, two tabs, double tap, back, signed out, offline, view-only, teacher, branch, other school, module off.
- **Runs:** eslint, tsc clean; client up to date; vitest 136 passed; API 190 passed, 0 failed (4 shards); `e2e` mock 89 passed.
- **`e2e:api` full (port 3210):** 176 passed, 1 failed, 1 did not run, 3 skipped (need a stopped service or lock an account).
  - The failure (21 module off, 401 on the module switch) and the module left on: the platform container on :8001 was recreated mid-run for a DB password change (lead). Switched off by hand, re-ran spec 21: **11 passed, 1 failed (B1)**, module-off passes, module off afterwards.
  - Earlier spec 21 runs failed twice from my own test (CSV parser; "empty" month had other specs' data), fixed.
- **B1, low-medium, fss-frontend** (`components/fee-desk/reason-form.tsx`): open a challan (or receipt) as principal, Void (or Reverse), type a reason, lose the connection, confirm. Expected: inline message, reason kept (as approve/reject do). Actual: "Something went wrong ... contact your school office", reason lost. Nothing is written. Older than this slice, on its screens. Fix: wrap the action in `keepOnFailure`.
- **B2, low, fss-frontend** (`receipt-page.tsx`, ~86-90): receipt that finishes a part-paid month reads "November Rs 2,333.35 / Discount -Rs 666.66 / Month total after discount Rs 3,333.35", which looks like a wrong sum. Fix: label the first figure as paid now.
- **B3, low, fss-frontend:** the approver who loses a race (or a stale tab) is told to reload, but "Confirm approval" stays on the card. Only one decision is stored.
- **MCP + print check (city-grammar, 360 and 1280):** student page, list, challan with long Urdu name and previous balance, receipt; challan and receipt print on one A4.
- **Not tested:** real phone, printer, Safari/Firefox; Urdu UI (only Urdu data); "fees changed, try again" on screen; parent role on discount screens.
- **State after:** ledger mismatches 0 (al-noor 60, city-grammar 212 challans); city-grammar fees off, limit 0; al-noor session 2026-27, December ungenerated, today unmarked, its two discounts unchanged.
- **Try (after B1):** see the QA note in `m4-fees-reports.md`; then as `accountant` ask from a student page, as `admin` approve at `/admin/fees/discounts`.

## Frontend (fix B1-B3, R1)
**Verdict: FIXED.** eslint, tsc clean; vitest 138 passed. `e2e:api` (3210): 15, 18, 19 passed; 20 + 21 re-run 18 passed.
- B1: void/reverse, setup heads and class fees, generate and discount forms keep the input; a lost answer says "we do not know if this was done. Reload and check first". Spec 21's B1 test unchanged, passes.
- B2: a month with a discount or earlier payment reads: discounts, month total, paid earlier, paid now. B3: the losing approver gets the message and only "Reload".
- R1: "Total of the classes below". `permission-matrix` uses `text-start`. B2 and B3 checks added to spec 21.
- First run: 40 passed, 1 failed (spec 20: the longer offline message was 99% on screen at 360x640), 2 not run; message shortened.

## QA (re-check)
**Verdict: READY FOR OWNER** (on 608b6e1). B1, B2, B3 and R1 are fixed.
- B1: spec 21's offline void/reverse test, unchanged, passes. B2: receipt RCP of a part-paid month checked at 360px (total, paid earlier, paid now). B3: losing tab shows only "Reload" (spec 21). R1: "Total of the classes below" seen as `accountant-main`.
- Spec 21: 12 passed. Full suites, state checks and failed runs: see "## QA" in `m4-fees-pdf.md`.
- **Still open, older than this slice (fss-backend, low):** W2, a stale role page can put a removed right back.
- **Try:** same start-up as in `m4-fees-pdf.md`. `accountant` se student page par discount maangein, phir `admin` se `/admin/fees/discounts` par approve karein, phir challan banayein.
