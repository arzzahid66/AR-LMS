# Handoff: M3 core: student attendance (teacher marking, office view, monthly report)

- **Milestone:** M3 (demo sprint day 2; see `docs/demo-sprint.md`)
- **Branch:** feature/m2-academics
- **Feature flag:** module `attendance` (off for all schools; on for al-noor in the dev seed)
- **Goal (one line):** a class teacher marks today's attendance on a phone (all present, tap the absentees, save), and the office sees today's status and a monthly report per section.
- **Status:** backend ☐ · security ☐ · frontend ☑ · pwa-mobile ☑ · qa ☑ · owner ☐

## Scope (lead, 2026-12-23)
- **Final design, not demo code:** table `student_attendance` from `docs/DB-ARCHITECTURE.md` §6.4: enrollment_id, date, status (P/A/L/LV/HD), source (only `manual` now), marked_by, marked_at; `unique(tenant_id, enrollment_id, date)`; index `(tenant_id, date, enrollment_id)`. All AGENTS.md tenant-table rules apply, incl. audit trigger and leak test. Columns we don't use yet (check-in/out, period, device) and `attendance_settings` are left out.
- **Module boundary:** code in `apps/api/app/modules/attendance/`; no imports from the internals of `modules/students`. Shared needs go through core services or SQL on the tables.
- **Module gate:** `attendance` must be on, with the same pattern as `students`. It needs students data, so say in your section what happens when `students` is off.
- **Permissions:** existing `attendance.view|manage`, branch-scoped (out-of-scope id gives 404).
- **Who may mark (lead assumption, owner can overrule):** a teacher marks and sees only sections where their linked staff record is the class teacher. Callers who also hold `academics.manage` in that branch (admin, principal) may use every section in it.
- **API:**
  - My sections for a date: name, student count, marked or not, counts per status.
  - Section sheet for a date: enrolled active students (roll no, name, status or null).
  - Save the whole sheet: one transaction, idempotent upsert; every enrolled student needs a status, foreign or duplicate enrollment ids are rejected. Two people saving at once must not create duplicates or a 500.
  - Office day view: all sections in scope for a date, with counts and "not marked yet".
  - Monthly report per section: per student, status by day and totals.
- **Dates:** school timezone (`Asia/Karachi` default), not UTC. No future dates. Teachers may save or correct only today; office callers may also correct past days in the current session. Every correction is in the audit log.
- **Unmarked is never shown as absent.**
- **Demo data:** dev seed turns `attendance` on for al-noor and adds about 2 weeks of realistic past attendance (Sundays skipped), idempotent; today stays unmarked for the demo.
- **Frontend (after backend + security):** API mode only; mock screens untouched. Follow the look of the existing teacher prototype. Teacher: my sections, then marking sheet (everyone Present by default, tap to change, summary, Save, edit same day). Office: `/admin/attendance` day view and monthly report. Menus from `/auth/me`.
- **Out of scope:** offline queue, notifications/push and the undo window, staff attendance, leave applications, holidays calendar, period-wise, QR/biometric.
- **Tests:** pytest (save, correct, date rules, teacher vs office, branch scope, other school 404, module off, concurrent save), leak test; vitest + API-mode specs `e2e-api/12-*`. QA runs the full suite once.
- **Carried in from M2 (small separate fixes, module `students`):** security L6 and L7 in `m2-academics-core.md` "Security re-check 2", each with a test.

## Backend
**Verdict: DONE, ready for fss-security** (fss-backend, 2026-12-23). API suite 149 passed, 0 failed (4 shards); ruff, ruff format, mypy clean; `make gen-client` run. Dev DB migrated to 0009; seed ran but added **no attendance** (see next bullet).

- **Dev DB blocker for the demo and e2e 12-\*:** al-noor's current session is a test leftover (`E2E my0fwv1a`, 2031-32, 3 enrolled); no session covers today, so attendance calls answer 422. The session with 34 enrolled (`E2E mxzza7hv`, also dated 2031) looks like the renamed seed one. Restore it to 2026-04-01..2027-03-31, set it current, re-run `make seed`. Not changed by backend.
- **Files:** migration `0009_student_attendance.py`; `app/modules/attendance/{__init__,records}.py`; `scripts/seed_dev.py`; tests `test_attendance_api.py` (new), `test_students_api.py`, `test_tenant_isolation.py`, `conftest.py`; `packages/api-client`.
- **Table:** `student_attendance` (§6.4; unique per enrollment+date, forced RLS, audit trigger, grants SELECT/INSERT/UPDATE, no DELETE). **Flag:** module `attendance`. **Permissions:** `attendance.view|manage`; "office" = also `academics.manage` in that branch.

| Method + path (under `/api/v1/attendance`) | Perm | Notes |
|---|---|---|
| GET `/sections?date=&branch_id=` | view | Both "my sections" (teacher) and office day view. `{date,today,sections[]}`: names, `is_class_teacher`, `editable`, `student_count`, `marked`, `unmarked`, `counts{P,A,L,LV,HD}` |
| GET `/sections/{id}?date=` | view | Sheet: `editable`, `marked`, `students[{enrollment_id,student_id,roll_no,name,status\|null}]` |
| PUT `/sections/{id}` `{date,records:[{enrollment_id,status}]}` | manage | Whole sheet; returns the sheet. 422 missing/duplicate/foreign, 403 teacher on a past day |
| GET `/sections/{id}/report?month=YYYY-MM` | view | `marked_dates[]`, `students[{…,days:{date:status},totals}]` |

- **Errors:** section not yours / other branch / other school 404; module off 403; no current session 409; future date or date outside the current session 422.
- **Behaviour:** saves lock the section row (last whole sheet wins); unchanged rows are not rewritten, so no extra audit entry. `GET /attendance` (old placeholder) kept: existing tests use it.
- **`students` off:** attendance keeps working (reads the core tables; no imports from that module), but students/classes cannot be edited.
- **L6 fixed:** a family with no students needs a non-empty branch scope for the permission. **L7 fixed:** moving staff to another branch re-checks the linked login.
- **Seed:** al-noor gets 14 days back (Sundays skipped), today unmarked; skipped if any attendance exists. `teacher` (class teacher of Grade 5 A) must change password on first login. city-grammar already had `attendance` on in the seed; left as is.
- **Assumptions (owner can overrule):** inactive staff record = not a class teacher; office also limited to the current session; no holiday/Sunday block.
- **Test:** `uv run pytest tests/test_attendance_api.py`.
- **Frontend next:** teacher list + sheet (default Present on the client; API returns null), edit while `editable`; `/admin/attendance` day view + report. Use `today` from the API, not the browser date. Show a dash for unmarked days.
- **Security, look at:** `_sections` scoping SQL; PUT validation; the `FOR NO KEY UPDATE` lock; `owner_resolve` lets `fss_owner` read every `tenants` row (seed filters by tenant).
- **Known gaps:** records have no section_id, so after a mid-session section change a student's history shows under the new section; the past-day sheet lists the current roll (a student who joined later must get a status on correction; a leaver is not on it, but stays in the report); past-day counts follow the current roll.

## Security
**Verdict: PASS** (fss-security, 2026-12-23; backend step). No critical/high/medium, 3 low. **Nothing has to be fixed before the frontend step.** M2's L6 and L7 are closed.

**Checked** (tests: attendance + students + tenant-isolation files 34 passed, 0 failed; 3 own probe tests passed, kept outside the repo; 149-test full run not repeated)
- **Table:** RLS enabled and forced. As `fss_app`: insert with another school's `tenant_id`, enrollment or `marked_by` refused; write without a user refused; DELETE refused; UPDATE/DELETE on `audit_log` refused; school B's UPDATE touches 0 of A's rows. In the leak test.
- **Teacher vs office:** both permissions are checked per branch and do not mix. Teacher in branch 1 + principal in branch 2: past day 403 in 1, 200 in 2, other sections of 1 give 404. `academics.manage` in one branch with `attendance.*` only in another gives 404 in both. View-only office sees the sheet with `editable=false` and cannot save. `branch_id` filter does not widen scope. Losing the role in the branch closes the section at once.
- **Save payload:** ids from another section, branch or a real school B enrollment, duplicates and missing students give 422, nothing written.
- **Dates:** school timezone; future, out-of-session and extreme dates (year 1, 9999) give 422, no 500.
- **Concurrency:** 6 parallel saves: all 200, no duplicates, one whole sheet wins.
- **Audit:** a correction logs old and new status and the actor; an unchanged re-save logs nothing.
- **Module off:** all four calls 403. **PII:** name and roll no only. SQL is fully parameterised.
- **L6:** view-only caller no longer finds a family without students, guardian phone/CNIC stay masked. **L7:** branch move re-checks the linked login (422).

**Findings (fix later, fss-backend)**
- **L1 (low; from reading the code, not probed):** `records.py:178` does not compare the teacher's staff branch with the section's branch, and `staff.py` PATCH leaves `sections.class_teacher_id` in place. A teacher with an all-branches role who is moved to branch 2 keeps seeing and marking the old section in branch 1. Fix: add `AND s.branch_id = c.branch_id` to the `EXISTS`, plus a test.
- **L2 (low, probed; backend's known gap):** no `section_id` on the record, so after a section change the new class teacher sees the student's earlier marks, and can overwrite today's mark made by the old one (audited). Same school only. Owner to accept, or store the section at marking time.
- **L3 (low; from reading the code):** `_enroll` does not lock the old section, so a transfer landing during a save can leave a mark from the old teacher. Audited and correctable.

**For fss-qa:** add mixed-role and real school B enrollment-id cases to the suite (only in my probes now).
**For the lead, before commit:** leave out `apps/web/pw.manual.tmp.config.ts` (temporary). `.env.example` is new to git and I did not read it (rule); confirm it holds placeholders only.
**Not checked:** dependency audit (`uv.lock` and web `package.json` unchanged), dev data on :8000, seed run (code read only).

## Backend (fix L1, lead)
**Verdict: security L1 fixed.** `_sections` now also requires the class teacher's staff branch to equal the section's branch (`records.py`). Tests added: staff moved to another branch, mixed roles across branches, a real enrollment id of another school. Ran: attendance + guards test files 20 passed; ruff, format, mypy clean. The full API suite has not been re-run since; QA must do that. L2 (no section stored on the record) and L3 stay open.

## Frontend
**Verdict: DONE, ready for fss-pwa-mobile** (fss-frontend, 2026-12-23). eslint and tsc clean; vitest 106 passed, 0 failed. API e2e: specs 00 + 06 18 passed; spec 12 4 passed (rerun alone after fixing one of its own selectors). al-noor afterwards: current session 2026-27, today unmarked. Mock screens unchanged (mock e2e not run). API mode only.

- **Routes:** `/teacher` (my classes today), `/teacher/attendance?section=<id>` (marking sheet); `/admin/attendance?date=` (day view), `/admin/attendance/<id>?date=` (view or correct), `/admin/attendance/<id>/report?month=YYYY-MM`.
- **Who sees it:** `attendance.view` (module off removes it, so no menu and `/teacher` goes to `/home`). "Attendance" on `/home` and menus goes to the day view with `academics.manage`, else to `/teacher`. Editing follows the API's `editable`.
- **Files:** `components/roll-call/*`, `lib/roll-call/{sheet,actions,errors,sheet.test}.ts`, `app/(admin)/admin/attendance/**`, teacher layout/pages, admin layout, `app/home/page.tsx`, `lib/school/permissions.ts`, `messages/en.ts`.
- **Unsaved state:** "Not saved yet" or "Unsaved changes: N" in the sticky bar; leaving/reloading with taps warns (not on in-app links). A failed save keeps the taps.
- **Tests:** new `e2e-api/12-attendance-api.spec.ts` uses **city-grammar** with its own class and teacher per run (attendance can't be deleted, so al-noor's demo day stays clean). It created a current session there (none existed); that stays. 00 and 06 now restore al-noor's current session.
- **Try it:** `pnpm dev` with `API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 FSS_ENV=local`, then `/login?school=al-noor`; `teacher` (first login forces a password change) or `admin`, password in `apps/api/scripts/seed_dev.py`. Saving in al-noor cannot be undone to "unmarked".
- **fss-pwa-mobile, check at 360px:** sheet with 30+ students (five buttons per row, sticky bar over the last row, safe area); report "Day by day" grid; date and month inputs on real phones (not tested on a real device; Firefox and desktop Safari show the month as a text box); save on a slow or dropped connection.
- **API gaps:** `/auth/me` has no staff display name (teacher greeting shows the username); day view has no branch names (read from `/branches`, needs `branches.view`); no module list in `/auth/me` (inferred from permissions).
- **For the lead:** `apps/web/pw.manual.tmp.config.ts` is still there (not mine; leave it out of the commit).

## PWA / Mobile
**Verdict: PASS** (fss-pwa-mobile, 2026-12-23).
- **Screens:** `/teacher`, `/teacher/attendance?section=`, `/admin/attendance`, `/admin/attendance/<id>` and `/report`, at 360x800, 390x844, 768 and 1280.
- **OK:** no sideways scroll; tested controls at least 44px (status buttons about 55x44 at 360); Save on screen without scrolling; bar does not cover the last row; long names wrap; report and day grid readable; a dropped save shows a clear message and keeps the taps. Marking is one tap per absentee plus Save.
- **Fixed** (`components/roll-call/marking-sheet.tsx`): running counts moved from the top of the sheet into the sticky bar (zero counts hidden), so the teacher sees "Absent: 3" next to Save while far down the list; bar spacing tightened.
- **Tests:** new `e2e-api/13-attendance-mobile.spec.ts`. `SHOTS=1 pnpm --filter web e2e:api 13-attendance-mobile 12-attendance-api`: 7 passed, 0 failed. eslint and tsc clean.
- **Screenshots:** `docs/handoffs/screens/m3-attendance-core/`.
- **Data:** al-noor read-only (Save never pressed; today 0 of 4 marked). Spec 13 keeps a reusable class "Mobile Att - A" (40 students, teacher `e2e-mobile-teacher`, past-day marks, today unmarked) in city-grammar.
- **Send back to fss-frontend (low, not blocking):** in-app links ("Back to my classes", top menu) drop unsaved taps without a warning; only reload/close warns.
- **Not checked:** real phone (native date/month pickers, safe area), RTL/Urdu, Lighthouse. The undo window, offline queue and push are out of scope; manifest and service worker were not touched by this slice.

## Frontend (fix after mobile, lead)
**Unsaved-marks warning added for in-app links** (`marking-sheet.tsx`): links ask for confirmation while there are unsaved taps; staying keeps them. The browser Back button is not covered. Check added to spec 13 (not run by the lead; QA runs it). Full API suite after the L1 fix: 150 passed (4 shards).

## QA
**Verdict: READY FOR OWNER** (fss-qa, 2026-12-24). No blocking bug. 2 low items and 1 demo-data cleanup below.

**Runs (final)**
- `PORT=3210 pnpm --filter web e2e:api`: 106 passed, 0 failed, 3 skipped (account lockout, platform down, API down: each needs a special environment).
- `pnpm --filter web e2e` (mock): 89 passed, 0 failed. eslint, tsc clean. API unchanged since 150 passed, pytest not repeated.
- Specs 12 + 13 + 14: 17 tests, all pass; unsaved-marks link warning works (13: stay; 14: leave).
- Earlier failed runs: the PC went into standby mid-test (spec 12 on 12-23; spec 14 "session lost" and spec 08 on 12-24, Windows Kernel-Power events match). Each passed on re-run; the final full run used a temporary keep-awake request. One spec 14 assertion of mine was too strict and was fixed.
- al-noor after the runs: session 2026-27 current, today (12-24) unmarked in all 4 sections.

**New `e2e-api/14-attendance-edges-api.spec.ts` (10, city-grammar):** double tap on slow network = one save; two people saving at once; session lost; class list changed; wrong/future dates in URL; teacher past day; no-class teacher, accountant, parent; other-branch principal; same names + Urdu across two schools; module `attendance` and `students` off/on (restored).

**Open (none blocking)**
- B1 (low; fss-backend/fss-frontend): module `students` off -> `/auth/me` drops `academics.manage`, so the office's "Attendance" opens `/teacher` (no past days or report from the menu; `/admin/attendance` by URL works). Steps: switch `students` off, sign in as admin, open Home. Expected `/admin/attendance`. Spec 14 asserts today's behaviour; change it with the fix.
- B2 (low, demo data; fss-qa/lead): al-noor Grade 5 A has 7 test students "Zaramy... Qureshi" left by M2 spec 09 (it adds one per run). They show in the demo sheet and report. Clean or reset the dev DB before the demo; spec 09 should move to city-grammar.
- Note for owner: two people saving one sheet = the last whole sheet wins, with no warning to the one saving later (audited). The browser Back button drops unsaved taps without asking. Security L2, L3 stay open.
- Seen in server log, not this slice: spec 04's forged server actions raise `TypeError: a.get is not a function` (M1 platform/auth actions; low, fss-frontend).

**Before commit:** leave out `apps/web/pw.manual.tmp.config.ts`. Spec 08 and `playwright.api.config.ts` now honour `PORT` (port 3200 is used by another app on this PC). Not tested: real phone, Urdu/RTL layout.

**How to try it (Roman Urdu)**
- Chalao: `pnpm dev` with `API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 FSS_ENV=local`, phir `http://localhost:3000/login?school=al-noor` (3000 busy ho to terminal wala port). Password: `DEV_PASSWORD` in `apps/api/scripts/seed_dev.py`.
- Teacher (`teacher`): Attendance -> Grade 5 - A. Sab Present hain; jo absent hai us par A dabao, phir Save. Ghalti ho to mark badal kar "Save changes".
- Office (`admin`): Attendance -> aaj kis class ki haazri lagi aur kis ki nahi. Date badal kar purana din khol kar theek kar sakte ho.
- Report: kisi class ke neeche "Monthly report" -> har student ke totals; "Day by day" se din-wise.
- Dhyan: al-noor mein Save dabane ke baad aaj ka din wapas "unmarked" nahi ho sakta. Demo se pehle Save mat dabana.
