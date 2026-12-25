# Handoff: M3 staff attendance (manual)

- **Milestone:** M3 (deferred items)
- **Branch:** feature/m3-staff-attendance (worktree), merged by the lead into feature/m2-import
- **Feature flag:** module `attendance`
- **Goal (one line):** the office marks the staff's day in a minute, and the principal sees who is late or absent and a monthly report.
- **Status:** backend ☑ · security ☑ · frontend ☑ · pwa-mobile ☑ · qa ☑ · owner ☐

## Scope (lead, 2026-12-25)
1. **Daily sheet** per branch and date (school timezone): active staff, "all present", then change the exceptions: P/A/L/LV/HD, optional check-in and check-out times, optional note. One record per staff member per day. No future dates; joined-on respected; a member who left stays in old reports.
2. **Late minutes** are computed from check-in and the member's shift start (`shift_start`, `shift_end` on `staff`, optional). No shift means no late minutes, never a guess. Status is what the office chose; the system only suggests "late". Worked minutes when both times are there. The record keeps the shift it was computed with, so a later shift change does not rewrite history.
3. **Past days:** same rule as student attendance (who may correct, reason needed, audited). Reuse that code's rules; two people saving the same sheet must not silently overwrite each other.
4. **Monthly report** per branch: per person days present, absent, late, leave, half day, unmarked, total late minutes; a person's own month in detail; CSV download with the same safety rules as the fee reports.
5. **Permission:** teachers hold `attendance.manage` for their students and must not mark or read staff attendance. Propose the narrowest existing permission (likely `staff.view` / `staff.manage`) and say why. Branch-scoped. Someone with the right may mark their own row, and the report shows who marked it.
6. Table `staff_attendance` per DB-ARCHITECTURE 6.4 and the AGENTS.md tenant-table rules, in the leak test. `source` is `manual` only for now.

**Out of scope:** QR/biometric/self check-in, leave applications, holidays, salary deductions, notifications, sandwich days.

**Screens (frontend step):** Attendance → Staff: daily sheet (phone first), monthly report, one person's month; shift times on the staff form.

## Backend
**Verdict: ready for security and frontend.** Module `attendance` (no new flag or permission key).

**Changed**
- New `modules/attendance/staff.py`, migration `0018_staff_attendance.py` (down_revision 0016; table `staff_attendance`, `staff.shift_start/shift_end`), `tests/test_staff_attendance.py`.
- `students/staff.py`: shift times on create/update/read. CSV safety moved to `core/csvfile.py` (fees reports use it). `core/tenancy.set_audit_reason`, `core/schemas.LocalTime`. Leak test, conftest cleanup, DB-ARCHITECTURE 6.4, openapi.json, TS client.

**Endpoints** (`/api/v1/attendance/staff`; other branch = 404)
- `GET /sheet?branch_id&date` (staff.view) · `PUT /sheet` (staff.manage)
- `GET /report?branch_id&month` · `GET /report.csv` · `GET /members/{staff_id}?month` (staff.view)

**Permission:** `staff.view` / `staff.manage`: admin and principal hold them, teachers and parents do not. A past day also needs `academics.manage` in the branch (same "office" rule as students), a reason, and the current session.

**Frontend**
- PUT body `{branch_id, date, reason?, records:[{staff_id,status,check_in?,check_out?,note?,version?}]}`. Send each row's `version` back; 409 = nothing saved, reload. Any subset may be sent; unchanged rows are skipped.
- Show `editable` / `reason_required`. "All present" is client side. Suggest "late" from `shift_start`. A/LV must have no times. Times are school wall clock `HH:MM`.
- Staff form: optional `shift_start` / `shift_end` (422 if end <= start; send null to clear).
- Screens show only when `/me` lists `staff.*`, which it does only while module `students` is on (also where staff records are made).

**Security, please look at:** branch rules in `_rows` / `_report` / `get_staff_month`; the `version` upsert; the past-day rule; `staff.manage` may mark its own row (`self_marked`, marker name shown); name and employee number cells in the CSV.

**Rules chosen (assumptions)**
- Late minutes only for P and L with check-in and shift start; none for HD. No overnight shifts (check-out before check-in is refused).
- The record keeps branch and shift from its first save. A past day first entered now uses the current shift.
- Unmarked = days the branch sheet was used and the person has no record (no holiday calendar). No leaving date exists, so for someone inactive or moved it stops at their last record.
- A person who left is on a past sheet only for days they were already marked.

**Test:** `make test-api`. Sharded full run: 244 passed, 1 failed, 2 skipped; the failure was the `set_config` guard test, fixed, then `test_guards` + `test_staff_attendance` 24 passed (full suite not repeated). ruff, format, mypy clean after the fix. No new seed data: add staff, enable `attendance` and `students`.

**Known gaps:** no person-level CSV; the audit reason is stored in `audit_log` only, not returned; `docs/erd/index.html` and the claude.ai ERD not updated.

## Security
**Verdict: PASS** (0 critical, 0 high, 1 medium, 6 low). Backend commit ce54e48 only; the screens are not reviewed.

**Findings, reproduced** (paths under `apps/api`; all for fss-backend)
- **S1 (medium) The "marked by self" flag can be removed afterwards.** `app/modules/attendance/staff.py:362, 499` compare `marked_by` with the staff record's *current* login. A `staff.manage` holder marks their own row, then PATCHes their staff record with `user_id: null`: the report went from `self_marked: true`, "Amir" to `false`, "staff" (the username), and the CSV count reads the same flag. The audit log keeps the truth but no screen shows it. Fix: store `self_marked` on the row at save time and report that.
- **S2 (low) Past days after the session's end are accepted.** `staff.py:249` checks only `starts_on`; student attendance checks both ends (`records.py:166`), and scope 3 says same rule. With the session ended 5 days ago, yesterday saved with 200 (right and reason were still required). Fix: check `ends_on` too, or have the lead confirm staff work between sessions and correct the docstring. Also `editable` is true for days the save refuses (900 days back).
- **S3 (low) UPDATE is granted on the whole table.** `migrations/versions/0018_staff_attendance.py:72`. As `fss_app`, rewriting `staff_id` and `date` of a row worked, although the docs say branch and shift are never rewritten. No endpoint does this. Fix before 0018 ships: grant SELECT, INSERT and `UPDATE (status, check_in, check_out, late_minutes, note, version, marked_by, marked_at)`, as 0010 and 0013 do for fees.
- **S4 (low) A NUL character in `note` or `reason` gives a 500**, and the error text contains the note (possibly medical), so it would reach the server log. `staff.py:79, 95`; `app/core/db.py:24` has no `hide_parameters`. Nothing is saved. Fix: refuse `\x00`, and set `hide_parameters=True` on the engine (helps every module).
- **S5 (low) `staff.manage` without `staff.view` reads the sheet**, notes included, from the PUT response (`staff.py:329`); GET answers 403. Needs a custom role. Fix: require VIEW in the branch for PUT too.
- **S6 (low) `GET /sheet` and `/report` have no `Cache-Control: no-store`**, unlike the CSV, `/members` and the fee reports. Fix: a router-level dependency as in `fees/reports.py`.

**Finding, from reading only**
- **S7 (low, lead) Merge with feature/m2-import:** 0017 and 0018 both follow 0016, so Alembic gets two heads and `upgrade head` fails; point 0018 at 0017. `core/csvfile.py` also exists on both sides: keep one `safe_cell`, plus `off_loop` from there. Re-run the fee CSV tests after the merge.

**Accepted, for information**
- A new branch may first-mark a day before a person moved in, if the old branch left it unmarked (reproduced, 200): no move date is stored; office right, reason and audit still apply.
- With `students` off and `attendance` on, the staff attendance API still answers for `staff.*` holders; staff PATCH is refused. Consistent with R5.2.
- `/members/{id}?month=<future>` answers 422 for another branch's staff and 404 for an unknown id. Needs a known UUID of the same school.

**Attacked and held (reproduced)**
- Rights: teacher and parent 403; other branch 404; view in one branch and manage in another does not mix; `academics.manage` in the wrong branch gives no past-day right; school B gets 404/422; attendance module off 403.
- Past day: day turned "past" by moving the school's date (timezone switch): the clerk gets 403 even for an unchanged resend, the office gets 422 without a reason, for corrections and first entries. No current session: 409.
- Reason: on every audit row of the save with the right actor. Three transactions on one physical connection, plus a rolled-back one: never carried over. Not run through PgBouncer.
- Saves: wrong, null, negative and huge versions 409; three racing saves from two branches during a move: at most one won, one row; client-sent branch, marker, shift, late minutes, source and tenant ignored.
- Database: RLS enabled and forced, composite keys, both triggers; no DELETE; cross-school inserts fail; `audit_log` UPDATE denied.
- Shift PATCH: view-only and teacher 403, other branch or school 404, bad or timezone times 422, racing start/end 409.
- CSV move: code identical apart from names; fee report tests pass.

**Test:** 12 throwaway probes passed; `test_staff_attendance`, `test_fees_reports`, `test_tenant_isolation`, `test_guards`, `test_openapi`: 55 passed, 0 failed; 0018 down and up clean. Full suite and dependency audit not run (no dependency change).

## Backend (fix S1-S6)
**Verdict: S1-S6 fixed.** 0018 edited in place (still down_revision 0016; S7 is the lead's relink). Not committed.

- S1: new column `staff_attendance.self_marked`, set by the server at save. The same person editing their own mark after unlinking their login keeps it true. Marker name then shows the username.
- S2: past days are allowed from the current session's start, also after its end. `editable` follows the same rule, including "no current session" (false for past days, save 409). The 422 text is now "date is before the current session".
- S3: `UPDATE` granted only on status, check_in, check_out, late_minutes, note, version, marked_by, marked_at, self_marked.
- S4: NUL in note or reason is 422 with a fixed message (no echo); `hide_parameters=True` in `core/db.py`.
- S5: `PUT /sheet` also needs `staff.view` (403 without it anywhere, 404 for a branch outside it).
- S6: `no-store` on successful responses of every staff attendance route.
- `core/csvfile.py`, `fees/reports.py` and the `db.py` line now match the main branch (ignoring line endings).

**Response changes:** none in shape; openapi.json and the TS client regenerate with no diff.
**Frontend / QA note:** a database already on the old 0018 needs `alembic downgrade 0016` then `upgrade head` before this code runs on it (`fss_fe` is one; an API started earlier keeps the old code until restarted).

**Test** (private database `fss_be`, dropped afterwards): staff_attendance, fees_reports, tenant_isolation, guards, openapi, students, attendance: 79 passed, 1 failed (my surrogate case, below). Case removed, then staff_attendance + guards + openapi: 33 passed. ruff, format, mypy clean; 0018 down and up clean. Full suite not run.

**Known gap, not fixed (existing, every module):** a lone surrogate (`"\ud800"`) in a length-limited text field is refused by Pydantic, but FastAPI then fails to encode the 422 that echoes it: 500, nothing saved, no text in the error. Needs one app-wide validation handler.

## Security (re-check of 1e8f4a9, and the web part)
**Verdict: PASS** (0 critical, 0 high, 1 medium open: S8). S2-S6 closed; S1 closed as reported, with S8 left over. S7 stays with the lead.

**Open**
- **S8 (medium, fss-backend, reproduced) The self flag can still be avoided by unlinking *before* marking.** `app/modules/attendance/staff.py:332, 395, 531`. Unlink own login, mark own row, link again: `self_marked` stays `false`, also after an unchanged resend. The earlier code showed `true` once the login was linked again, so this order is new. Fix: keep the stored flag and report `a.self_marked OR coalesce(a.marked_by = s.user_id, false)` in both queries. Someone who never links again is then still unflagged; the marker's username shows, and the staff change and the mark are both in the audit log. Fine to accept.

**Re-checked and held (reproduced)**
- S1: mark, then unlink: stays true, also when the same person edits again while unlinked. Another person's edit sets it to false, which is right: the new marker is named. A client-sent `self_marked` is ignored.
- S2: `editable` and the save agree on the session's first day, the day before it, a past day after the session ended, no current session, and today. A reason is still required after the end.
- S3: trying every column as `fss_app`, exactly the nine granted ones can be updated; `staff_id`, `date`, `branch_id`, shift, `source` and audit columns are refused. Every kind of save still works.
- S4: NUL is 422. `hide_parameters` is in the shared engine builder, so the API, platform and worker all get it (reading).
- S5: manage without view 403; view and manage in different branches 404, with the same body as an unknown branch id, and nothing from the sheet in it.
- S6: `no-store` on sheet and report.

**Web part, from reading the working tree only (still changing; no browser run)**
- Teachers: the menu entry and every page need `staff.view` and the module, checked on the server before any staff data is loaded; otherwise "No access". Read-only users get no inputs or shift form.
- Server actions refuse mock mode, platform host and forwarded calls, check input with a strict schema and send only listed fields. A direct call gains nothing: the API decides.
- CSV route: same pattern as fees; branch and month validated, token stays on the server, `no-store` and `nosniff`, fixed redirect path. Names and notes are rendered as text (no raw HTML).
- **W1 (info, fss-frontend)** A sheet opened today and saved after midnight sends `reason: null` (`sheet-form.tsx:155`): the API refuses, which is safe, but no reason box appears until a reload. Refresh the sheet on that error.

**Test:** 15 of 15 probes; `test_staff_attendance`, `test_guards`, `test_tenant_isolation`, `test_openapi` 51 passed; web `lib/staff-attendance` 7 passed. Fee report tests not rerun (safe_cell unchanged). The final web commit needs a quick diff look if access, actions or the CSV route change.

## Frontend
**Verdict: ready for pwa-mobile.** API mode only; flag: module `attendance` (screens also need `staff.*`, which `/me` lists only while `students` is on).

**Screens** (`/admin/attendance/staff`)
- Daily sheet (`?branch_id&date`): Attendance > Students | Staff tabs. "All present", P/A/L/LV/HD, times and note, "Mark late" suggestion, unsaved state and leave warning, reason for a past day, conflict choice after 409.
- `/report` (`?branch_id&month`) with CSV; `/{staffId}?month` one person's month.
- Shift times: on `/admin/staff/new` and a "Shift times" box on each card of `/admin/staff`.

**Roles:** `staff.view` = see; `staff.manage` = edit (admin, principal). Teacher, parent, accountant: no entry, "No access". A role with `staff.view` outside the office day view gets its own "Staff attendance" menu entry.

**Files:** `components/staff-attendance/`, `lib/staff-attendance/`, `app/(admin)/admin/attendance/staff/`, `e2e-api/26-staff-attendance-api.spec.ts`; edited: admin layout, `roll-call/day-view`, students staff page/forms/actions/schemas, staff new page, `messages/en.ts`.

**Assumptions**
- Nothing is preselected (unlike the student sheet); only changed rows are sent.
- After a 409 the typed rows stay; rows someone else saved need "Keep my entry" or "Use saved entry" before saving.
- Without `branches.view` the picker says "Branch 1, 2"; an all-branches user without it sees "no branch to show".

**Open locally:** API with module `attendance` + `students`, `API_URL` set for web; `/login?school=city-grammar`, `admin` / password in `scripts/seed_dev.py`. Seeded staff have no shift: set one first. A DB on the old 0018 needs downgrade 0016, upgrade head.

**Tests:** eslint, tsc clean; vitest 170 passed. `26-staff-attendance` 8 passed (last run, on commit 67e3e48). `09`, `11`, `14` + `26`: 30 passed with own school and platform APIs (before the last small screen edits). `10`, `12`, `13` passed in an earlier run.
- First run of 09-14: 4 failed, 9 not run. Two were the new hidden name text on the staff card (fixed). Two: `14` used the default platform URL, i.e. the dev platform on :8001.
- **Lead:** that run switched city-grammar `attendance` and `students` off and on again on the dev database (the spec restores them; audit rows and super admin logins remain). Set `PLATFORM_URL` for `11` / `14`.

**Security W1 fixed:** a sheet saved after midnight now shows the reason box and keeps what was typed (`sheet-form.tsx`, `actions.ts`; covered by spec 26, which rewrites the sent date).

**For fss-pwa-mobile (360px):** long sheet with the sticky bar (more than 10 staff, small height), keyboard open on time/note/reason, native time pickers, the two tab rows pushing the list down, conflict box, CSV download in the installed PWA, day grid in the report.

## PWA / Mobile
**Verdict: PASS**

**Checked** with 35 staff (long and Urdu names) at 360x640, 390x844, 768x1024, 1280x800: sheet, times and note open, conflict, past day with reason, monthly report with day grid, one person's month, shift box, new staff form. Overflow 0 and targets under 44px 0 everywhere; no page errors.
- "All present" plus one exception: two taps.
- Keyboard open (simulated as 360 and 300 px high): the note field stays above the sticky bar. The bar is 105-227 px tall.
- Lost connection on Save: message in the bar at once, marks kept, saves after reconnect.

**Fixed** (`components/staff-attendance/sheet-form.tsx`)
- Conflict choice was far off screen (y=6432 on a 640 screen): the sheet now scrolls to it, and to the next one after each choice.
- Reason box that appears after midnight is scrolled into view (spec 26 covers the box, not the scroll).
- Spec 26: asserts the conflict box is in view.

**Minor, not changed (lead / fss-frontend to decide)**
- At 360x640 no staff row is on the first screen (first row at y=611: two tab rows, branch, date). One scroll. Hiding the page description and putting branch and date on one line would help.

**Runs** (private stack: APIs 8010/8011, web 3220, database fss_fe2)
- vitest 170/170, eslint 0, tsc 0.
- Specs 26, 09, 11, 12, 13, 14: 40 passed, 0 failed.

**Not tested:** real phone and its keyboard, native time pickers, CSV download in the installed PWA.
Screens: `docs/handoffs/screens/m3-staff-attendance/`

## QA
**Verdict: READY FOR OWNER** (2026-12-25). No blocking bugs.
Tested committed code `cff886f` on a separate stack (fresh DB at 0018, seeded; APIs 8012/8013; web 3210), so the import work hot-reloading into dev could not interfere.
- Specs 26, 09, 10, 11, 12, 13, 14 (staff sheet, students/staff screens, student attendance): 41 passed, 0 failed.
- New `apps/web/e2e-api/28-staff-attendance-edges-api.spec.ts`: 6 passed. First run 1 passed, 1 failed, 4 not run (my own wrong expected message).
- Numbers: one month, every status, six people (shift, no shift, Urdu name, joiner, leaver, mover). Hand-computed totals and late minutes equal on report, own month, CSV and database; 32 sheet cells equal the database. 0 failures. (First run 5 failures: my script sent `active` instead of `status`.)
- Saves: 4 racing saves, one wins; a request with one stale row saves nothing; shift change does not rewrite history; correction keeps the record's shift; past-day reason is in `audit_log`.
- Roles: principal reads and writes by right; accountant, branch accountant, parent, teacher 403; anonymous 401; read-only cannot save; branch clerk gets 404 on another branch and only own-branch days of a moved person; other school 404/401; attendance off 403; students off: screens' permissions gone, API still answers (accepted by Security).
- MCP at 360px and desktop with 40 staff: all present, one absent, save = 3 taps; bar with counts and Save stays on screen.
- Dev: 0018 there is the fixed one (`self_marked`, column grants); sheet, report, CSV answer 200 for both schools (read only).

Usability notes (none blocking, fss-frontend / owner):
- No search, and no "show only absent / late" view: with 40 staff the principal scrolls to find who is missing. The bar shows counts only.
- The monthly report is one tall card per person, also on desktop; a table would be quicker to compare.
- `PATCH /students/staff/{id}` ignores unknown fields with 200 (existing behaviour).

Not tested: real phone and native time pickers, CSV download in the installed PWA, Security S8's order (unlink, mark, link) by hand, the shared full suites (held for the import slice).

**How to try (owner):** school `city-grammar` mein `admin` se login karein (password `apps/api/scripts/seed_dev.py` mein). Attendance -> Staff -> "All present", jo ghair hazir hai us par A dabayein, "Save changes". Late dekhne ke liye pehle Staff screen par shift time set karein, phir "Times and note" mein check-in likhein. "Monthly report" se CSV download karein.
