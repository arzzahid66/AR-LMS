# Handoff: demo sprint fixes (fees Q1–Q4, defaulter phones, section on attendance)

- **Milestone:** M3 + M4 (follow-up to `m3-attendance-core`, `m4-fees-core`)
- **Branch:** feature/m2-academics
- **Feature flag:** existing modules `fees`, `attendance`
- **Goal (one line):** a cashier always knows whether money was recorded, a lost connection can't record a payment twice, and old attendance stays with its section.
- **Status:** backend ☑ · security ☑ · frontend ☑ · pwa-mobile ☑ · qa ☑ · owner ☐

## Scope (lead, 2026-12-24)
**Backend**
1. **Section on attendance** (RULES R7, last item; m3 security L2): additive migration 0012 adds `section_id` to `student_attendance` (composite FK, index), backfilled from the enrollment, then NOT NULL; the backfill must work with forced RLS and the audit trigger. Saving stores the section being marked. Sheet, day overview and monthly report use the stored section for existing marks: the old section's report keeps the student's marks up to the move, the new section shows only its own. A mark made today by the old section can't be silently overwritten by the new class teacher. Name the behaviour you choose for that case.
2. **Defaulters phone** (RULES R4, last item): full guardian phone in the defaulters list for `fees.manage` in that branch. `fees.view` only stays masked. No other endpoint changes.
3. **Q3:** fee student search tells the client when more than 20 match (additive response change).
4. **Q4:** 10 seconds of clock leeway in `core/tokens.py` for school tokens; check whether the platform token check needs the same. An expired token must still be refused after the leeway.
5. Whatever the frontend needs for Q2: the student's payments of today with receipt number, amount, time and cashier, if the student fee endpoint lacks it.

**Frontend**
1. **Q1:** when a save is refused because someone else collected first, the cashier sees "Nothing was saved" and the other receipt (number, amount, cashier). The message must survive the page refresh.
2. **Q2:** keep the unanswered attempt (idempotency key + exact body, no names or phones) in `sessionStorage` until the server answers, so it survives a reload; then offer to check it, which resends the same key and body. Clear it on any definite answer and on logout. Never send it to another school or as another user. Also show the student's payments of today on the collect page.
3. **Q3:** "More than 20 matches, type more" hint. Defaulters: phone as a `tel:` link when it is not masked.

**Out of scope:** m4 S3, S5, S6; B1; paging of defaulters; browser Back guard.

**Data rules:** e2e writes only in city-grammar; al-noor's December challans stay ungenerated and today's attendance unmarked. The lead resets the dev DB after QA. Port 3200 belongs to another app: use `PORT=3210`.

## Backend
**Verdict: DONE** (fss-backend, 2026-12-24). All 5 items. Nothing committed.

**Changed**
- `migrations/versions/0012_attendance_section.py` (new): `section_id` NOT NULL, composite FK, index `(tenant_id, section_id, date)`. Backfill runs as owner with RLS not forced and audit triggers off, inside one transaction.
- `modules/attendance/records.py` (sheet, overview, save, report), `modules/fees/payments.py`, `core/tokens.py`, `platform/security.py`, `scripts/seed_dev.py`, 4 test files, `docs/DB-ARCHITECTURE.md` 6.4/7, OpenAPI + TS client.

**Moved student already marked today by the old section**
- Not listed on the new section's sheet or counts for that date; shows there from the next (unmarked) day. The old section keeps, sees and can correct the mark.
- Saving it from the new section (stale sheet or hand-made request): 409 "a student was already marked for this day in their previous section; reload the sheet", nothing saved. Checked before and after the insert; the upsert also never updates another section's row.

**API for frontend** (no new endpoints, permissions or flags)
- `GET /api/v1/fees/students`: each row has `more_matches` (true on all 20 rows when there are more). Still a list.
- `GET /api/v1/fees/students/{id}`: `payments[]` (also receipts) has `received_today` (school timezone), with `receipt_no`, `amount_minor`, `received_at`, `received_by_name`. Reversals are included: filter on `reverses_payment_id` / `reversed_by_payment_id`.
- `GET /api/v1/fees/defaulters`: `guardian_phone` full with `fees.manage` in the student's branch (so the default accountant now sees it). Otherwise unchanged: masked with `students.view`, `null` without it.
- Attendance save can now return 409: show the message (check the screen does).
- Q4: 10 s leeway for school AND platform tokens (PyJWT also rejects a future `iat`, same clock risk).

**Runs**
- Full API suite (4 shards, throwaway DB): 170 passed, 0 failed (22 + 32 + 48 + 68). `make lint` clean, `make gen-client` run.
- 0012 on the throwaway DB, 2 schools with rows and a moved student: upgrade, downgrade, re-upgrade OK; row count, `updated_at` and audit count unchanged; FORCE RLS and triggers back on. One first attempt failed in my test script (roll number clash), not in the migration.
- Dev DB: `make migrate` 0011 -> 0012; 1089 rows before and after, all with a section. `fss-qa-testdb` was recreated and is left running. No web tests run.

**For fss-security**
- The 0012 backfill (NO FORCE on 3 tables, triggers off) writes no audit rows by design.
- Full phone condition in `list_defaulters`; the 409 check in `save_attendance_sheet`.

**Known gaps**
- Backfill uses the enrollment's current section: students moved before 0012 have old marks under the new section.
- A past day nobody marked lists a moved student under the new section (office could mark it there).
- The new class teacher is not told why the student is missing from today's sheet.

## Security
**Verdict: PASS** (fss-security, 2026-12-24; backend part only, `apps/web` not reviewed). No critical, high or medium. 4 low, none blocks QA.

**Checked by probe**
- **0012:** forced to fail after the backfill (name clash on the index): everything rolled back, still at 0011, no column; RLS flags, policies, triggers and grants identical to before. Same catalog check identical after success and after downgrade. FK is composite and validated; another school's `section_id` is refused by it. App role under school B reads and updates 0 of A's rows.
- **Attendance after a move:** the new class teacher sees no old mark (sheet, report), gets 404 on the old section and 409 when saving the student. Ids of a marked classmate, another branch, another school and a random uuid all give the same 422, so the 409 reveals nothing about them. Old class teacher: still today only.
- **Races:** in both orders the first committed mark and its section stay (see S1).
- **Defaulter phone:** 7 role mixes over 2 branches: full only with `fees.manage` in the student's branch, masked with `students.view`, `null` without it, 403 without `fees.view`. A branch cashier gets no full number from the fee search, fee student, challans, receipt, student list or student record.
- **Tokens (school, platform access, platform challenge):** 5 s drift accepted; expired by 12 s, `iat` 14 s ahead, missing claims, wrong audience, wrong secret, `none` and HS512 refused. (`nbf` 60 s ahead refused: school token only.)
- **`more_matches` / `received_today`:** 25 matches in another branch neither show nor set the flag; another branch's student is 404.

**Findings**
- **S1 low**, `attendance/records.py:381` (second check) with `:241`: the student is moved and marked by the new section while the old teacher's save is in flight. The old save returns 200 although that student's status was not stored (not in the returned sheet). No mark is lost or overwritten, but the teacher is not told. Fix: after the insert, 409 if any submitted id has a mark that day with another `section_id`, without the `e.section_id = :sec` condition (keep it in the first check, it prevents id probing). Owner: fss-backend.
- **S2 low**, migration 0009 grant (`UPDATE` on the whole table): "never rewritten" (R7.5) holds in the API code only; the app role can update `section_id` in SQL. A later bug could move old marks (it would be audited). Fix: column-level UPDATE grant or a guard trigger, in a later migration. Owner: fss-backend.
- **S3 low**, `0012:40`: NOT NULL without a default, so an API still on the old code cannot save attendance once 0012 has run (error, no data loss). Also, downgrade drops the stored sections, and a re-upgrade fills them from the current enrollment. Fix: deploy migration and API together outside school hours; do not downgrade in production without a backup. Owner: lead (deploy note).
- **S4 low**, `.env.example` is untracked and I may not read it (access denied, not worked around). Before committing, check it holds placeholders only. Owner: lead.

**Notes**
- The backfill writes no audit rows: accepted, no mark changes and the migration is the record.
- The old class teacher can still change a moved student's mark today: matches the behaviour backend named.
- `deleteSection` now also refuses a section with only old marks, but says "section has enrolled students" (wording only).
- No dependency changes, so no audit run.

**Runs** (throwaway DB, own database `fss_sec`): attendance, fees, tenant isolation, auth files 60 passed, 0 failed; own probes 6 passed, 0 failed (one first failed on my own setup: due date before issue date).

## Frontend
**Verdict: DONE** (fss-frontend, 2026-12-24). Q1, Q2, Q3 and the attendance 409. Nothing committed. No API change needed.

**Screens** (no new routes or flags; modules `fees`, `attendance`)
- `/admin/fees/collect?student=…` (`fees.manage`): "Paid today" list. A refused save shows "Nothing was saved" plus the other receipt (number, amount, cashier) after the refresh, even at zero balance.
- Unanswered save: key + exact body in `sessionStorage`, per school + user + student. While it exists only "Check this payment" is offered (no second amount). Checking may record it now; the screen says so.
- Cleared only by receipt, 400/409/422, or a 403/404 on a first send. Kept on lost connection, 5xx, expired session, 403/404 on a check. Sign out clears all.
- The server action compares school + user with the session before sending.
- Search: "More than 20 matches, type more." Defaulters `tel:` link already existed; now tested.
- Attendance marking: the 409 has its own message, the list refreshes without that student, other taps stay.

**Files:** `lib/fee-desk/{attempt,actions}.ts`, `components/fee-desk/{collect-form,collect-page}.tsx`, `components/sign-out-form.tsx` (new; used by `app-shell`, `/home`, `/change-password`), `lib/roll-call/{actions,errors}.ts`, `messages/en.ts`, vitest files, e2e 12, 15, 17.

**Runs:** eslint 0, tsc 0, vitest 115 passed; `PORT=3210 pnpm --filter web e2e:api 12-attendance 13-attendance 14-attendance 15-fees 16-fees 17-fees`: 52 passed, 0 failed (first run). Mock e2e not run.

**Open locally:** `http://localhost:3210/login?school=city-grammar`, `accountant` / seed password; `fees` is off for city-grammar (switch on in the console).

**For fss-pwa-mobile (360px):** pending-payment card (reload keeps it), "Nothing was saved" notice with receipt link, "Paid today" list, search hint, the attendance 409 message in the sticky bar (long text).

**Known limits**
- The unanswered attempt shows only on that student's collect page, and only in the same tab; closing the tab loses it ("Paid today" still shows what was saved).
- If backend fixes S1 with the same 409 text, the old section's teacher would read "previous section" wording; it then needs a neutral message.

**Shared state:** e2e wrote test data in city-grammar only; its `fees` module is off again. al-noor still has October and November challans only. The dev DB needs the planned reset.

## Backend (fix S1, lead)
**Verdict: DONE.** After the insert, `save_attendance_sheet` answers 409 "a student is not in this section" if any submitted student has a mark that day from another section, so a skipped mark is never reported as saved (the web already shows this text as "The class list has changed"). New test: transfer during a save, both race orders. Full API suite 172 passed (22+32+48+70); ruff, format, mypy clean. S2 stays open for a later migration; S3 is a deploy note.

## Security (web + S1 re-check)
**Verdict: PASS** (fss-security, 2026-12-24). No critical or high; 1 medium (W1, fix before a real school uses fees), 3 low. S1 is closed.

**Checked** (code reading + probes)
- **Stored attempt:** student id, amount, method, reference and key only; slot is school + user + student. The action compares school + user with the live session first: another user or school, a failed session check or an expired session sends nothing. A tampered body is refused, extra fields are dropped, and the API still applies permission, branch and balance.
- **Keep / clear:** kept on no answer, 5xx, login redirect, and 403/404 on a check; cleared on receipt, 400/409/422, 403/404 on a first send, sign-out. The API commits before it answers and looks the key up before the balance: 4 parallel sends gave one payment, and a resend after a reversal or after someone cleared the balance returns the same receipt.
- **Forced password change:** payment refused with 403, nothing written.
- **"Someone else collected":** uses only the student's own payments, which need `fees.view` in that student's branch. A cashier of another branch gets 404 on student, receipt and payment.
- **Error text, `tel:`:** rendered as React text; `tel:` scheme is fixed, masked numbers are not linked.
- **S1:** other section, other branch, other school, random id, moved-unmarked and moved-marked students all give the same 422. The new check only runs on ids already accepted as this section's; its 409 saves nothing.

**Findings**
- **W1 medium**, `collect-form.tsx:100` (pending card), `attempt.ts:5`: a payment can be recorded twice through an old attempt. The first send never arrives; the cashier collects the same cash on another device or tab (new key); later, or the next day in a restored tab, they press "Check this payment" and it is saved as a second payment if the balance allows (probe: 201, 2 payments). The card shows no date, "Paid today" is empty the next day, and the only way to drop the attempt is to sign out. Fix: store the time and show it, label the button as saving ("Check or save"), and add a confirmed "Already collected another way, forget it"; ideally ask for confirmation when the student has a payment newer than the attempt. Owner: fss-frontend.
- **W2 low**, `attempt.ts:71`, `collect-form.tsx:69,74`: `clearAttempt` does not compare the key. A late answer to attempt A (page left and reopened while saving) could remove a newer unanswered attempt B. By reading only; very narrow. Fix: clear only when the stored key is the answered one. Owner: fss-frontend.
- **W3 low**, `sign-out-form.tsx:9`: signing out drops an unanswered attempt without a warning (as scoped); a partial payment that did arrive shows only under "Paid today". Fix: warn when one exists. Owner: fss-frontend.
- **W4 low**, `apps/web/pw.manual.tmp.config.ts`: untracked temporary file pointing at port 3200 (another app). Do not commit it. Owner: lead.

**Runs:** own vitest probe of `collectPayment` (mocked API) 10 passed, 0 failed; own API probes on the throwaway DB (`fss_s4`) 2 passed, 0 failed. No browser run. S2, S3 and S4 above stay open; `.env.example` not read.

## PWA / Mobile
**Verdict: PASS** (fss-pwa-mobile, 2026-12-24). One layout fix. Nothing committed.

**Checked** at 360x640 and 360x800 for message visibility; 360, 390, 768, 1280 for overflow, 44px targets and split amounts
- Collect: "Nothing was saved" (form and nothing-due states), offline send then "Check this payment" after reload, slow send (button disabled, "Saving…"), "Paid today", 20+ matches hint.
- Defaulters (al-noor, read only): full phone `tel:` link 44px; long names were put into the page by the test.
- Attendance 409 at 360x640: message and Save both on screen, sticky bar under half the height.

**Fixed**
- `components/fee-desk/collect-form.tsx`: the "Nothing was saved" notice and the pending card scroll into view when they appear. In one run "Check this payment" was only 56% on screen at 360x640.
- Tests: `e2e-api/16-fees-mobile.spec.ts` (2 new), `12-attendance-api.spec.ts` (small-phone asserts).

**Runs** (`PORT=3210 pnpm --filter web e2e:api ...`), tsc 0, eslint 0
- `12-attendance 16-fees-mobile 17-fees-month-api`: 29 passed, 1 failed (my test: a challan due before today is refused).
- `16-fees-mobile -g "small phone|long names"`: 1 failed, 1 not run (the scroll issue above); after the fix 2 passed.
- Final, after the fix: `16-fees-mobile 17-fees-month-api`: 25 passed, 0 failed. 12 passed 5/5 in the first run.

**Screens:** `screens/m4-demo-fixes/` (refused-other, no-answer, paid-today, defaulters)

**Notes**
- Not mine to fix: security W1 changes the pending card (date, forget button); recheck it at 360x640 after that change.
- Shared state: city-grammar has new payments (reversed by the test) and a leftover class "Mobile Overdue" (1 student, fee set, no challan); its `fees` module is off again by the specs' restore. al-noor only read.

## Frontend (fix W1-W3)
**Verdict: DONE** (fss-frontend, 2026-12-24). Nothing committed.
- **W1:** the card shows when the try was made (or "not recorded" for the old format), says pressing "Check or save this payment" may record it now, and links the fee history. It reloads "Paid today" on show and on return to the tab; buttons wait for that, and a failed load says so.
- **W1:** "Already collected another way, forget it" asks first, sends nothing, returns to an empty form. "Paid today" is now always shown (with an empty text). No extra confirm for a newer payment (security's "ideally").
- **W2:** an attempt is cleared only when its request key matches. **W3:** sign out asks first only when this user has one (`owner` prop on `AppShell` / `SignOutForm`).
- Files: `components/fee-desk/{pending-card (new),collect-form,collect-page}.tsx`, `lib/fee-desk/{attempt,actions}.ts`, `sign-out-form.tsx`, `app-shell.tsx`, 2 layouts, `/home`, `/change-password`, `lib/auth/api.ts`, `messages/en.ts`, tests.
- Runs: tsc 0, eslint 0, vitest 118 passed. `PORT=3210 pnpm --filter web e2e:api 15-fees 16-fees 17-fees`: first run 3 failed, 18 passed, 17 not run (my bug: an effect returned `scrollIntoView`'s promise, which crashed the card); after the fix 38 passed, 0 failed.
- Card with both actions fully on screen at 360x640: asserted in spec 16 (offline and after reload). Screenshots not retaken: `no-answer.png` shows the old card.
- Shared state: city-grammar test writes only; `fees` is off again.

## QA
**Verdict: SEND BACK** (fss-qa, 2026-12-24) to fss-frontend, for one medium bug (B1). The demo fixes themselves passed. Nothing committed.

**Added:** spec 12, section change on the student screen then both monthly reports; spec 15, defaulter phones by role (al-noor, read only). Already covered: pending payment after a lost session and as another user in the same tab (spec 17).

**Runs** (keep-awake request per e2e run, ended with it; no power settings changed)
- eslint 0, tsc 0, vitest 118 passed, TS client up to date. pytest not repeated (no `apps/api` change since 172 passed).
- Mock `pnpm --filter web e2e`: 89 passed, 0 failed.
- Full `PORT=3210 pnpm --filter web e2e:api`: 146 passed, 1 failed (B1), 3 skipped (the "API is stopped" cases), 14.3 min.
- Earlier targeted runs: `12 15` 17 passed, 1 failed (my test: wrong status code "LT"); `12` 5 passed, 1 failed (two presses of "Save class" moved the student back: B1); `12` again 5 passed, 1 failed (B1).
- Server log in the full run shows "Failed to find Server Action" / "a.get is not a function" around the forged-action tests (03/04), which pass.

**Bugs**
- **B1 medium, fss-frontend** (M2 code, not from this slice): `components/students/forms.tsx` `EnrollForm`. Steps: admin, open a student, choose another section, "Save class". The class line shows the new section, but the dropdown goes back to the old one. Pressing "Save class" again moves the student back without saying so (and changed the roll number in my run). Expected: the dropdown keeps the new section. Likely cause: the form is reset after the action and the select keeps its first default. The new spec 12 test fails until fixed (soft check; the report checks after it pass).
- Related, not tested: other edit forms with a dropdown and the same pattern (e.g. `EditStudentForm`). Spec 11 presses "Save class" twice, so it can hide B1; make it one press with the fix.

**Passed**
- Reports after a move: old section keeps Late + Absent; new section lists the student with none of them, then only its own mark.
- Phones: admin and accountant get the same full numbers as `tel:` links; `accountant-main` a matching subset; parent refused.
- After the runs: ledger mismatches 0 (al-noor 74 challans, city-grammar 223). al-noor modules unchanged, session 2026-27, 0 December challans, today unmarked. city-grammar `fees` off. Ports 3100/3210 free; 3200 and Langfuse untouched.

**Not tested**
- `fees.view`-only masked phone on screen (API tests and security probes only); real token expiry (cookies cleared instead); a real phone; screenshots not retaken.
- Lead: security has not re-reviewed the W1-W3 fix (new action `refreshPaidToday`, sign-out owner prop); it touches the money screen.
- `auth-api` specs change dev passwords: reset the dev DB before anyone logs in.

**Try karne ka tareeqa** (dev DB reset ke baad)
- API chal rahi ho (`make dev`), phir `apps/web` mein `API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 FSS_ENV=local` ke saath `pnpm build` aur `pnpm start -p 3210`.
- `http://localhost:3210/login?school=al-noor`, user `accountant`, password `apps/api/scripts/seed_dev.py` (`DEV_PASSWORD`) mein hai.
- Fees > Collect: student search karein, payment save karein, "Paid today" dekhein. Fees > Defaulters: number par tap se call.
- `admin` se: student ka section badlein, phir Attendance mein dono sections ki monthly report dekhein (B1 fix hone tak "Save class" sirf ek dafa dabayein).

## Security (re-check W1-W3)
**Verdict: PASS** (fss-security, 2026-12-24). W1, W2 and W3 are closed; no new findings. Code reading + probes, no browser run.
- **W1:** the card shows the time, says the button may record the payment, links the history and waits for the reload of "Paid today" (if that fails, it warns but still allows both actions). "Forget it" asks first and sends nothing. Accepted rest: a cashier who ignores all this can still save the old attempt; the server cannot tell the two apart.
- **`refreshPaidToday`:** takes no input, sends no payment, returns only true/false. It redraws with the live session, so the API's permission and branch checks apply; after a change of user or school the page gets the new owner and the old card is not shown. No own owner check needed.
- **`made_at`:** stays in the browser; never sent to the API. An unreadable time does not drop the attempt.
- **W2:** cleared only when the request key matches. **W3:** the question appears only for this user's own attempt; Cancel stops the sign-out and keeps it. Another user's leftover attempt in the tab is still removed silently on sign-out (as scoped).
- **Runs:** own action probe 12 passed, 0 failed; `vitest run lib/fee-desk` 12 passed, 0 failed. W4 (`pw.manual.tmp.config.ts`) is still untracked: do not commit it.

## Lead: B1 fix and final runs (2026-12-24)
**Verdict: READY FOR OWNER** (QA's only blocker B1 is fixed; the full suite was re-run by the lead, not by fss-qa).
- **B1:** React resets a form after its action and a select then falls back to its first default. The selects in all save forms now get `key` = their saved value: `components/students/forms.tsx`, `fee-desk/setup-forms.tsx`, `platform/{create-school-form,school-controls}.tsx`, `school/new-user-form.tsx`. Checks: spec 12 (section), 11 (class teacher), 05 (school plan). The new-user, create-school and fee-head selects have no check of their own.
- **Seed:** every demo school now gets the current session 2026-27. On a fresh DB city-grammar had none, so enrolling failed.
- **Runs:** first full API-mode run on a fresh DB: 144 passed, 1 failed (spec 09, the missing session), 2 did not run, 3 skipped. After the seed fix, on another fresh DB: 147 passed, 0 failed, 3 skipped. Mock e2e 89, vitest 118, eslint, tsc, ruff, mypy clean. API suite 172 passed (before the seed-only change).
- **Dev DB:** reset; the old one is kept as `fss_backup_20261224` in the same Postgres.
