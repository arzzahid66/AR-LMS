# Handoff: M3 leave requests for students

- **Milestone:** M3 (attendance)
- **Branch:** feature/m3-leave-requests (on feature/m3-attendance-alerts), worktree `.claude/worktrees/m5-parent`
- **Feature flag:** new `leave_requests` (starts off for all schools); also needs `parent_portal` and module `attendance`
- **Goal (one line):** a parent asks for leave on the phone, the school approves or rejects it, and the attendance sheet already shows the child as On Leave on those days.
- **Status:** backend ☑ · security ☑ · frontend ☑ · pwa-mobile ☑ · qa ☑ · owner ☐

## Scope (lead, 2026-12-26; docs/ATTENDANCE.md 2 and 5, docs/PARENT-PORTAL.md)
**Parent (linked children only; anyone else's child is 404):**
1. Asks for leave for one child: first and last day, reason (3-500 characters). From 3 days back (sick today or yesterday) to 60 days ahead, at most 30 days long, inside the current session, for an enrolled active child. Two open or approved requests of one child never overlap.
2. Sees the child's requests, whoever of the guardians sent them, with status: waiting, approved, rejected (with the school's note), withdrawn. May withdraw a waiting one, and an approved one until its first day.

**School (`attendance.manage`: a teacher for the sections whose sheet they may mark, the office for its branches; `attendance.view` reads only):**
3. A list "Leave requests", waiting ones first, with a count on the attendance page; filter by status; child, class, days, reason, when asked. Approve, or reject with a required note the parent will see. A decision can be changed (approve to reject and back) until the last day has passed; who and when is kept in the audit log. Two people deciding at once: the second is told, nothing is overwritten silently.
4. Nobody decides a request for a child they are a guardian of.

**Attendance sheet:**
5. On a day covered by an approved leave an unmarked child is pre-selected as On Leave with a small "approved leave" mark. The teacher still saves the sheet and may choose otherwise: nothing is written without a person (R7.4). "All present" leaves these children on leave.
6. Marks already saved are never changed by a decision. If a saved mark differs from an approved leave, the sheet shows a hint so that the teacher can correct it.
7. A waiting request shows as a hint only ("asked for leave") and changes nothing.

**Rules**
- Reason and note are private: only linked guardians and staff with the right in that section or branch see them; never in logs, alerts or CSV. The parent sees that the school decided, not the staff member's name.
- After a section or branch change the child's current section decides who handles the request. Inactive child: requests are read only.
- Bounded: at most 5 waiting requests per child and 10 new ones per parent login per day; lists are paged. No DB work in the sheet that grows with old requests.
- New table: tenant_id, RLS enable + force, composite keys, audit columns + trigger; leak test. Overlap and double decisions are stopped by the database, not only by a check first.

**Out of scope:** staff leave (next slice), attachments (no upload storage yet), push message about the decision, leave balances, holidays calendar, half-day leave, sandwich days.

## Backend
**Verdict: done.** Security M1, L1-L3 fixed. Full API suite 394 tests: 392 passed, 2 skipped (no Pango on Windows), two parts on two databases. ruff, format, mypy, client check clean. Not committed.

**Flags:** `leave_requests` + `parent_portal` + module `attendance` (any off = 403, sheet `leave` null). No new permission.
**Parent** (`/api/v1/parent/children/{student_id}/leave-requests`; role parent, linked child else 404; no-store)
- `GET ?page&page_size(20, max 50)` -> `{today, can_request, earliest|null, latest|null, max_days, items:[Mine], total, page, page_size}`, newest first
- `POST {from_date, to_date, reason}` -> 201 Mine; 422 dates/reason; 409 overlap, 5 waiting, not enrolled/inactive; 429 10 a day
- `POST /{request_id}/withdraw` -> Mine (safe to repeat); 409 too late
- Mine = `{id, from_date, to_date, days, reason, status, note|null, asked_at, decided_at|null, can_withdraw}`
**School** (`/api/v1/attendance`)
- `GET /leave-requests?status&page&page_size(50, max 200)` (`attendance.view`) -> `{today, waiting, items:[Req], total, page, page_size}`; waiting first (oldest first). Badge: `waiting` (any filter).
- `PUT /leave-requests/{id}/decision {decision: approved|rejected, note?, version}` (`attendance.manage`) -> Req; 403 own child; 404 not yours; 409 stale/withdrawn/passed/not enrolled/overlap (show `detail`, reload); 422 reject without note
- Req = `{id, student_id, admission_no, name, class_name|null, section_name|null, from_date, to_date, days, reason, status, note, asked_at, decided_at, version, own_child, can_decide}`
**Sheet:** each student has `leave: "approved"|"pending"|null`; `status` is untouched and saving is unchanged.

**Frontend:** pre-select LV when `status == null && leave == "approved"` (mark "approved leave"; "All present" skips them); hint when `status != null && status != "LV" && leave == "approved"`; `leave == "pending"` = "asked for leave" only. Status values: pending|approved|rejected|withdrawn. Use `can_*`/`earliest`/`latest`, not own date maths.

**Files:** migration `0023` (`student_leave_requests`, exclusion constraint, flag, `btree_gist` in new schema `extensions`), new `modules/attendance/leave.py`, `records.py`, attendance `__init__`, `main.py`, `tests/test_leave_requests.py`, conftest, isolation test, api-client.
**Run:** `make migrate`, turn the two flags on for a school, `make test-api`. No seed data added.
**Sheet of 60, 12000 requests** (local, medians of 10): load/save 108/207 ms with leave, 108/194 ms without.

**Security, look at:** scoping SQL in `leave.py` (`_SCOPED`, `_scope`); app may UPDATE only status/note/version, no DELETE; reason and note are copied into `audit_log` (app cannot read it). `main.py` now answers 422 (was 500, on every school route) for a lone surrogate in any body.
**Choices to confirm:** an approved leave can be withdrawn up to and INCLUDING its first day; either guardian may withdraw; a waiting request can get its first decision after its last day (needed for "sick yesterday"), only changes stop then; all days must lie within -3..+60.
**Known gaps:** a child not yet enrolled in a new session: branch office reads, nobody decides; the platform API still 500s on a lone surrogate; `btree_gist` needs the contrib package (in the official Postgres image and Neon).
**After security (shapes unchanged, 0023 not edited):** M1: own child is also matched by the caller's staff CNIC/phone against the child's guardians (`leave.py` `_own_children`; keys moved to `core/identity.py`); a caller with neither on the staff record is still matched by login only. L1: ask, decide, withdraw read everything again after the lock. L2: NaN/Infinity = 422. L3: the sheet shows `pending` only to who may see the request now.
**L4 (no code change):** run `ANALYZE` after a bulk import or a restore, or the request list is slow until autovacuum has run (a query rewrite did not help enough).

## Security
**Verdict: PASS (API, migration 0023, web). No critical, high or medium open.** Last check 2026-12-26, on an own database and an own full stack behind PgBouncer.

**Earlier findings, tested again**
- **M1 fixed:** teacher with a separate parent login: `own_child` true, decision 403. Matches across `0300-1234567` / `+92 300 1234567`, Urdu digits, CNIC with and without dashes; empty, "-" and an all-zero CNIC match nothing. The moved `phone_key` / `cnic_key` are the same code, line for line.
- **L1 fixed:** changed during the lock wait: section 404, inactive child 409, unlinked parent 404. **L2 fixed:** NaN and Infinity 422. **L3 fixed (read; the backend's test passes).** **L4:** run `ANALYZE` after an import or restore (operations note).
- **L5 open, low:** `apps/api/tests/env.sh` is empty and untracked; do not commit it.

**New, all low, none blocks**
- **N1 (fss-backend or owner), reproduced:** `leave.py` `_own_children` can confirm a guessed phone or CNIC. A user with `staff.manage` and `attendance.view` but only masked guardian data put a guessed phone on their own staff record; `own_child` turned true on the right one. Each try is an audited staff edit, and no seeded role has this mix (admin and principal see the numbers anyway). The same right lets someone clear their own CNIC and phone to get past the rule. Accept, or refuse edits of one's own staff phone and CNIC.
- **N2 (fss-backend), reproduced:** placeholder phones match: "0" or "00000000000" on both records blocks that person's decision (a colleague can still decide). Two numbers in one phone field match nothing. Fix: ignore phones under 10 digits or of one repeated digit, in `_own_children` only (the import uses the same key).
- **N3 (fss-frontend), reproduced:** `leave-list.tsx:22`: a rejection was saved but its answer got lost; sent again, it says "Someone else changed this request first, so nothing was saved", although the user's own rejection stands. Nothing is written twice. Fix the wording: "already changed, maybe by your first try".
- **N4 (app-wide, not this slice), reproduced:** sign-out is a soft navigation. The leave reason stays in the document's script tags after sign-out, and after the next parent signs in in the same tab, until a full load. Never visible, also not with Back; not in storage, caches or history. Reading it needs developer tools or a script on the page, so low on a shared phone. Smallest fix: when the login form mounts in a document that was not first loaded at `/login`, call `window.location.reload()`; that also covers expired sessions.

**Reproduced and fine**
- **Server actions** (a real decision request, replayed): no cookie and `x-action-forwarded` go to login; foreign or `null` Origin 500 and nothing saved; parent, view-only and another class's teacher refused; the row stayed `pending`, version 1. API error text is mapped to own words, never shown.
- **Lost connection:** buttons and note stay; the second send is stopped by the version. **Old tab** of parent A after parent B signed in: nothing saved, the page turns to B's child.
- **Pages:** another parent's child id shows none of their data; a parent on the teacher or office page goes to `/parent`; HTML and router data are `private, no-store`; router data without a cookie redirects. Browser storage and caches empty; no reason or note in the web or API log.
- **Switches:** flag off (spec 41) and attendance module off: no page data, no link, no count. View-only: no buttons.
- **`playwright.api.config.ts`:** `API_URL` alone or `PLATFORM_URL` alone is refused.
- **From the first check (API):** access by link, school, branch and section; 16 withdraw/approve races; both limits in parallel; RLS forced, no DELETE; `audit_log` unreadable for both app roles; migration up, down, up, dump and restore.

**Owner to know:** reason and note (often health) stay in `audit_log` for good. Staff without CNIC and phone on their record are matched by login only.
**Read only:** sheet hints, `leave-forms.tsx` date limits (the API checks them again), `parent_portal` off on the web (same check as `leave_requests`; the API side is tested).
**Not checked:** a real Neon database, a real phone, iOS, dependency audit (no dependency changed).
**Run:** leave + isolation tests 43 passed; spec 41 6/6 on the own stack; 6 import tests on phones, families and guardians passed (the full import file was cut off by my time limit); own API and web probes.

## Frontend
**Verdict: done, ready for pwa-mobile (and the web part of security).** `apps/api` not touched. Not committed.

**Screens** (API mode; flags `leave_requests` + `parent_portal` + module `attendance`; off = no link, no card, routes 404)
- Parent `/parent/attendance/leave?child=`: ask (first/last day, reason), list with status and school's note, withdraw with a confirm, paging. Linked from attendance and from the Home "today" card (active child).
- Teacher `/teacher/attendance/leave`, office `/admin/attendance/leave` (`attendance.view`): filters, 20 per page, approve, reject with note, change. Own child, someone-else-first and passed days in plain words; view-only: no buttons.
- Waiting count: card on `/teacher` and `/admin/attendance`.
- Sheet: approved leave pre-selects LV on unmarked children ("Approved leave"), still counts as not saved; differs and "asked for leave" hints. The API sheet has no "All present" button: the default already keeps leave.

**Files:** new `lib/leave/*`, `components/parent/{api-leave,leave-forms}.tsx`, `components/roll-call/leave-*.tsx`, 3 pages, spec 41; changed sheet, day views, parent home/attendance, `lib/parent/data.ts`, `messages/en.ts`.

**Runs** (own stacks `fss-m5lv`, `fss-m5lv2`, migration 0023): vitest 241/241; `eslint`, `tsc` clean; e2e-api 41 6/6, 13 3/3, 14 10/10, 32 4/4, 37 4/4, 38 7/7, 39 8/8, 39-unset 1/1; mock `teacher-parent` + `shell` 47/47.
- Earlier red runs, all green on rerun: slow sign-in/page loads on a busy machine (API reloads while `apps/api` was being edited), my own test mistakes, and spec 14 aimed at the wrong platform API (next line).
- **Spec 14 trap:** it reads `PLATFORM_URL` (default `127.0.0.1:8001`), not `PLATFORM_API_URL`. My first run therefore used the DEV platform: al-noor's `attendance`, then `students` module were switched off and back on there (restored by the test's `finally`; audit rows remain). Set `PLATFORM_URL` for spec 14.

**Try it:** flags `leave_requests` and `parent_portal` on for al-noor. `/login?school=al-noor` as `admin` / `fss-dev-pass-2026`, make a parent login on a student page; parent: Attendance > Ask for leave; admin: Attendance > Leave requests.
**For pwa-mobile:** date pickers on real iOS/Android (min/max may not be enforced by the picker; form and API refuse); long lists; reject box with the keyboard open; sticky "Approved: name" line; sheet bottom bar with leave. Screenshots: `screenshots/m3-leave-requests/`.
**Not tested:** real phone, screen reader, a lost connection during a decision, desktop beyond the office list.
**API notes:** no problem found from the web side. Security's M1/L1-L3 are the backend's.

## PWA / Mobile
**Verdict: PASS** (2026-12-26). `apps/api` not touched. Not committed.

**Checked** at 360, 768, 1280 with a class of 50, long, Urdu and unbroken names, reasons and notes: parent leave page (4 children, 28 requests, paging), teacher and office lists, sheet with both hints. No sideways scroll, no target under 44px (page body), parent page also with `dir=rtl`. Statuses are words, not colour alone. Dates read "26 Dec 2026". Slow send + double tap = 1 request. Sheet bar 145px at 360, "Not saved" visible, offline save keeps marks. No `localStorage`/`sessionStorage`/Cache entry; page is `private, no-store`; SW has no fetch handler; Back after sign-out shows nothing.

**Fixed**
- Parent send and withdraw with no connection showed "Something went wrong" and lost the typed reason. Now the page stays, with a message (`leave-forms.tsx`).
- Reason and note boxes are `dir="auto"` for Urdu typing.
- Sheet: the mark buttons' group now carries the leave hint for screen readers (`marking-sheet.tsx`).
- Spec 41: asserts offline send, offline withdraw and the group's description.

**Sent back / open (low, fss-frontend, none blocks)**
- Lost connection while rejecting: the typed note is hidden with the buttons, and "Reload the list" itself needs a connection, so the note is retyped.
- Read, not run: after a sent request the "Last day" picker keeps the old first day as its minimum until "First day" is chosen again.

**Notes (not from this slice)**
- Sign-out is a soft navigation: the earlier page's data stays in the document's script tags (not visible, not stored) until the next full load. For fss-security.
- Four long child names take half of a 360px screen before the form (`ChildSwitch`).
- The native date picker's day/month order follows the phone's language.

**Runs** (stack `fss-m5lv2`): vitest 241/241; `eslint`, `tsc` clean; e2e-api 41 6/6, 13 3/3, 14 10/10, 37 4/4; mock `teacher-parent` + `shell` 47/47.
- 37 first failed on the reused database (seeded child already marked today, then an odd fee balance); 4/4 on a freshly seeded one.
**Not tested:** real phone, iOS/WebKit (not installed), real keyboard (only a 400px-high window), screen reader, Lighthouse.
**Screenshots:** `screenshots/m3-leave-requests/pwa-*.png`.

## QA
**Verdict: READY FOR OWNER** (2026-12-26). No critical, high or medium fault. Application code not touched; not committed.

**Runs** (private stacks, `0023` from scratch and down/up; fake push service only)
- API pytest in Linux with PDF tests, all 396 passed, 0 skipped. Not one pass: 372 + 23 (my container lacked `PLATFORM_JWT_SECRET`) + 1 (finding 1). ruff, format, mypy, openapi export, generated client, eslint, tsc clean. vitest 241/241. Mock e2e 89/89.
- API-mode e2e: 330 tests, 327 passed, 3 skipped (API-down and lockout ones). Not one pass: spec 40 needed reruns (finding 2). Includes 41 6/6, 42 14/14, 39-unset and the no-keys test.
- New `42-leave-requests-edges-api.spec.ts`, 14 tests: every scope point not in 41, including parallel asks, two deciders, withdraw against approve, midnight (school timezone moved), session change, flags/module off, two schools, alerts through the real worker, and in the browser ask to "Leave" in the parent's month and a lost connection during a decision.
- The lead's four changes: placeholder phones, lost connection (before and after the save), "Last day" limit and reset, config refusal with one URL: all hold.

**Findings (all low, none blocks)**
1. `test_parallel_resets_leave_other_schools_alone` (M2, not this slice) failed twice on a busy PC (3.1 s, limit 2 s); 3/3 passed when idle. fss-backend: loosen the bound.
2. Spec 40 on a slow PC: one test passed its 240 s limit (alone 2.9 min); the admin token expired after 15 min (fixed: signs in before each test).
3. `fake-push/compose.yml` header step 2 did not work (`python` has no certifi; Git Bash rewrites `/out`). Fixed the comment; the fixed command and step 3 work.
- Accepted before: N1, N4, L4. A child cannot be moved to another branch by any screen or API, so only the other branch office's lack of access was tested.

**Not tested:** real phone, iOS/WebKit, screen reader, a real push service, Neon, production host routing, load.

**How to try it** (dev data only)
1. `make dev`, `make migrate` (`0023`), `make seed`; web in API mode (`API_URL`, `FSS_DEV_TENANT_HEADER=1`, `FSS_ENV=local`), rebuilt.
2. Super Admin console: flags `leave_requests` and `parent_portal` to pilot and on for al-noor; module Attendance on.
3. `/login?school=al-noor`, login source `apps/api/scripts/seed_dev.py`. As `admin` make a parent login on a student page (the password shows once).
4. Parent: Attendance > Ask for leave (today). Admin or class teacher: Attendance > Leave requests > Approve.
5. Teacher: open that class's sheet; the child is already on Leave; Save. Parent: the month shows Leave.
6. Also: Reject with a note (parent sees it), Withdraw, and a second request for the same days (refused).

**Leftovers:** delete by hand: the empty folder `apps/web/e2e-api/fake-push/cacert.pem/` (made by my first, failed step 2; git-ignored, but it breaks step 2 until gone) and `apps/api/tests/env.sh`. Stopped stacks `fss-qa17`, `fss-qa17b`, `fss-qa17t` with volumes and image tags.
