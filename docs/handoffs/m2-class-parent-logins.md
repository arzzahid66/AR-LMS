# Handoff: M2 parent logins for a whole class

- **Milestone:** M2 (parent accounts)
- **Branch:** feature/m2-class-parent-logins (on feature/m2-parent-login), in the worktree `.claude/worktrees/m4-reports`
- **Feature flag:** `parent_portal` (existing, off)
- **Goal (one line):** the office picks a class section, makes logins for all its parents in one go and prints the slips.
- **Status:** backend ☑ · security ☑ · frontend ☑ · pwa-mobile ☑ · qa ☑ · owner ☐

## Scope (lead, 2026-12-25)
**Office (`students.manage` in the section's branch; nothing for view-only users):**
1. Page "Parent logins", reached from Students: pick class + section (current session) and see one row per PRIMARY guardian of its enrolled active students, with their children in this section. A guardian with two children there is one row.
2. Row status: `none` · `never_signed_in` (temporary password never used) · `active` · `disabled` · `blocked` with the reason (child in another branch: head office; account with other roles). Counts per status on top.
3. **Make logins:** ticked rows get a login (`none`) or a new temporary password (`never_signed_in`, for a lost slip or a lost answer). `active`, `disabled` and `blocked` are never touched by the batch. The server decides by the state under the row lock, not by what the screen showed.
4. Sent in small batches (server cap 10 guardians per request) one after the other with a progress line; one batch is one short transaction. A guardian that fails does not undo the others: the answer has a result per guardian (`issued` or `skipped` + reason). If the connection drops, finished rows keep their slips on screen and the unanswered ones show as `never_signed_in` after a reload, so they can be made again.
5. **Slips:** printed by the browser, several per A4 page with cut lines, never split over two pages: school name + logo, guardian, children with class, portal address, username, temporary password, "change it at first sign-in", valid-until date. Passwords only in memory, gone after leaving (ask first), never stored, logged or put in a URL.

**Temporary passwords expire (closes P7):** 14 days after they were set by a parent-login route (single or batch). An expired one: the correct password gives a clear "expired, ask the school office" and no session; a wrong one gives the same neutral answer as always. A new password starts again; changing the password clears the date. Users who were not set by these routes are unaffected; no date for existing rows.

**Limits:** hashing before the DB connection and in turns as in `parents.py` (other schools must stay fast); an hourly limit per office user that allows a normal school (about 600 an hour for batches) next to the existing 100 for single ones.

**Out of scope:** SMS/WhatsApp sending, second guardians in the batch, PDF from the server, whole school in one click.

## Backend
**Verdict: done, ready for security/frontend.** Migration `0021` (after `0020`): nullable `users.temp_password_expires_at`; not applied to dev.

**Endpoints** (`/api/v1`; `students.manage` in the section's branch; module `students` + flag `parent_portal`; `no-store`)
- `GET /students/parent-logins?section_id=` -> `{class_name, section_name, counts: {none, never_signed_in, active, disabled, blocked}, rows: [{guardian_id, first_name, last_name, relation, status, blocked_reason: null|"other_branch"|"other_roles", username|null, valid_until|null, children: [{id, admission_no, first_name, last_name}]}]}`. 403 view-only, 404 section outside your branches, 409 no current session.
- `POST /students/parent-logins` `{section_id, guardians: [{guardian_id, seen_valid_until}]}` (1-10; `seen_valid_until` = the row's `valid_until` string unchanged, null if none) -> 200 `[{guardian_id, outcome: "issued"|"skipped", reason, username, temporary_password, valid_until}]` in request order (nulls when skipped). `reason`: `not_in_section`, `active`, `disabled`, `other_branch`, `other_roles`, `changed`, `username_taken`. 409 parent role missing or has permissions; 422; 429 (>3 password requests at once, or 600 batch passwords/hour: nothing written); 503 + `Retry-After`: send the same batch again.
- Single create/reset now also return `valid_until` (`IssuedLogin`).
- `POST /auth/login` adds 403 `{"detail": "this temporary password has expired: ask the school office for a new one"}`, only after the right password (403 is also "school suspended": match the text).

**Rows:** enrolled active students of the current session, one row per primary guardian, children = theirs in this section. `never_signed_in` = the temporary password was never used since it was set, or has expired unchanged. Signed in once but not changed = `active` (single reset on the student page).

**Two people, one section:** batches of a school take turns. A batch resets a password only if `seen_valid_until` still matches, so the second run answers `changed` and the first run's slips keep working; reload to see them as `never_signed_in`. Someone who reloads and ticks such a row again replaces the password on purpose: the earlier slip then fails and nothing tells its printer. A lost answer: reload, tick again.

**Expiry:** 14 days from single create/reset or batch; cleared by change password and reset link; existing rows have none. After it: login 403, and access and refresh tokens from before answer 401 (checked on every request). Wrong password, unknown, locked and disabled stay identical (same statements).

**Files:** `modules/students/parents.py`, `auth.py`, `core/tenancy.py`, `migrations/versions/0021_temporary_password_expiry.py`, `tests/test_parent_batch.py` (new), `tests/test_auth.py`, `packages/api-client` (regenerated).

**Frontend:** the page and slips (school name, logo, address from `/tenant`); send ticked rows 10 at a time, one after another; keep issued passwords in memory only; show `valid_until`; the login action must show the expired message.

**Security, look at:** the expiry check in `_authenticate` and `refresh`; the batch's lock order (school advisory lock, guardians by id, users by id); unused hashes are made for rows that end up skipped.
**Tests/load:** 191 passed, 0 failed (auth, parent logins, batch, roles, guards, openapi, module flags, hosts, students, isolation, platform, modules, import); ruff, mypy clean; full suite not run. Real API + PgBouncer: 5 office users, 20 batches, 28 passwords in 24 s, no 503; another school's student list max 0.71 s (idle 0.14 s).

## Security
**Verdict: PASS** (re-check of C1-C4 after the first PASS). C1, C2, C3 and C4 are closed; nothing new above low. Own Postgres (migrated to 0021) + PgBouncer (pool 20) + real uvicorn, on a shared PC, so times are rough. `[R]` reproduced, `[C]` read only.

**Re-check**
- **C1 closed [R].** 30 parent tokens looping on the batch: all 403, no queue, no hash. The other school's office batch took 2.1-3.3 s, all 200 (idle 0.6 s; before the fix 13 s and a 503). 5 office users x 3 requests: other school 0.8-1.7 s (was 8.9 s).
- **What is left of the flood belongs to S2, not to this slice [R].** The same 30 tokens on plain `GET /students`, which has no gate, slow the other school as much (lists 2.0-2.5 s against 1.8-2.2 s; sign-in up to 4.4 s against 3.2 s). It is ordinary request load and needs the per-IP limit at the edge before a public deploy.
- **Pre-check [R].** No token, bad token, other school's host, unknown host, no right, must-change, flag off, module off: batch and reset give the same status, text and header as the ungated list. Nothing is skipped after it: with a request held in the queue, removing the right, revoking the token, disabling the user or turning the flag off gave 403/401/401/403 and no login was made. Its transaction closes before the queue and before the body is read [C].
- **`Gate(per_school=1)` [R].** Order is first come, first served per user: with one user holding 3 requests, a colleague came second, other schools ran alongside, and the 4th request got 429. Cancelling the holder and a waiter freed the turn. A turn cannot be held for long: at most 10 hashes, then short lock waits [C]. Within one school the turns are now one at a time: 5 users x 3 looping got 19 x 503 of 30; with one batch each they fit in the 10 s wait. The web must resend on 503.
- **Import routes unchanged [C]:** no `check`, no school limit, same locks and messages; import tests not run by me.
- **C3 closed [R].** Refresh forced to hold the token while a reset, an office disable and a `/users` disable came in: no deadlock, no 500, and the new refresh and access tokens were dead afterwards, also after enable. Replaying a used refresh token still answers 401 and ends every session of that user; the same token twice at once: one 200, one 401.
- **C2 closed [C].** Blocked rows and accounts with other roles return no username; batch results and the 409 answers do not name the account. Low, optional: the single `GET .../login` still shows `last_login_at` and `must_change_password` of such an office account.
- **C4 closed [C].** The batch has its own words for the wait.

**From the first check, still valid** (code unchanged there)
- Access [R]: teacher, accountant, parent 403; other branch, other school, other school's section 404; school A's token on school B 401; flag off 403.
- Foreign ids in a batch (other section, branch, school, made up) all answer `not_in_section` [R]. `other_branch` says only that a child elsewhere exists (accepted earlier).
- Races [R]: two batches in opposite order plus single creates, resets, disables, enables: no guardian got two passwords, no 500, no deadlock, no parent user without a guardian. Import and link/unlink against a batch: read only.
- Expiry [R]: old access token, change-password, refresh, disable then enable do not get round it. A reset link does by design (needs their mailbox) [C].
- Wrong, expired + wrong, locked and unknown give the same status and text; times within the noise [R].
- Passwords are not in `audit_log`, logs or URLs; answers are `no-store` [R]. Over 600 an hour nothing is written [suite].
- Migration 0021 [R]: audited; `fss_platform` has no right on the column; RLS unchanged.

**Open elsewhere:** S1 and S2 (visitor address, per-IP limit) from `m2-parent-login.md`, before a public deploy.
**Runs:** re-check probes 4 passed, 0 failed, plus one short load run; first check 4 probe groups and `test_parent_batch.py` 6 passed, 0 failed. Not run: full suite, web, dependency audit.

## Backend (fix C1-C4)
- C1: create/reset/batch check token, module, flag and `students.manage` in a short transaction before any turn or hash (`check=` in `core/body.py`); one school holds one of the two turns (`Gate(per_school=1)`; import gate unchanged).
- C2: list rows that are `blocked` have `username` and `valid_until` null; single `GET .../login` has `username` null when the account has other roles. **Web:** `parent-login.tsx` shows `pl.otherRoles` only when `username` is set: use `canManage && state != "none" && !manageable` instead.
- C3: `refresh` locks the user (key share), then the token, the order reset and disable use.
- C4: a waiting batch answers 503 `someone else is making parent logins for this school, try again in a moment` (+ `Retry-After: 5`).
- No schema change from these fixes.
- **Tests:** 197 passed, 0 failed (3 parallel parts, incl. new ones for C1-C4); ruff, format, mypy clean. Full suite is the lead's.
- **C1 measured** (other school's batch, 30 parent loops, busy PC): before 9.9-14.9 s and one 503 (idle 1.9-3.1 s); after, all 200 in 4.5-11.0 s (idle 1.8-3.8 s; same tokens on ungated `GET /students` give 5.5-6.1 s). With 5 office users x3: before 5.6-7.3 s, after 2.0-2.6 s; their school got 4-7 x 503 of ~15 (one turn per school). Edge rate limit (S2) still needed.

## Frontend
**Verdict: done, including C1-C4; ready for security, pwa-mobile and QA.** Flag `parent_portal` (module `students`). Nothing committed.

**Screens**
- `/admin/students/parent-logins` (button on the Students page): `students.manage` with the flag on; view-only gets "no access", flag off 404. Class-section picker (current session), counts per status, one row per parent with children and reason when blocked.
- `none` rows ticked; `never_signed_in` ticked by hand with "the older slip stops working". "Make logins" confirms new vs replaced, then sends 10 at a time, one after another, `seen_valid_until` unchanged.
- 503/429 with `Retry-After`: the same batch is sent again (up to 5 times), then stops with a text. Hourly 429 stops at once. Dropped connection: slips so far stay, unanswered rows are named, "Reload the list" keeps the slips. Double tap sends once. Every skip reason in plain words.
- Slips: browser print, 2 x 4 on A4 with dashed cut lines, never split; only slips on paper (also from the browser's own Print menu). Print again while the page is open; "Remove the slips" clears them. Leave warning while slips exist or a run is on.
- One slip component for single and batch (`login-bits.tsx`); single slip and panel now show valid-until.
- Login: the 403 "temporary password has expired" text is shown; other 403s unchanged.
- C2: the student page shows "other roles" from `students.manage` + state + `manageable`. A user with manage in another branch only could see that text on a view-only child.

**Runs** (worktree; own Postgres at head 0021, APIs on the C1-C4 code, 1 worker; stopped, container removed)
- eslint 0; tsc 0; vitest 195/195.
- Specs 32, 34, 35: 17/17 on the C1-C4 backend.
- Before C1-C4: auth-api, auth-isolation, 09, 10, 11 passed. In one long run 3 auth-isolation tests timed out after my API lost its database connection; rerun alone 7/7.
- Not run: auth-api "forgot password" (reads the API container's log), mock e2e, other e2e-api specs.

**Try it:** lead applies `0021` to dev; `http://localhost:3000/login?school=al-noor`, `admin` / `fss-dev-pass-2026`, Students > Parent logins.

**For fss-pwa-mobile (360px):** the list with long and Urdu names, confirm and progress, slips card; print / "save as PDF" from a phone browser (Android Chrome, iOS Safari: the 8-per-page layout is only checked in desktop Chromium); leaving with slips on screen.

**Back (added):** with slips or a single password on screen, browser Back asks once with the leave text (`lib/leave-guard.ts`; links and the section picker too); specs 32 + 35 8/8, eslint 0, tsc 0, vitest 195/195.
Checked in desktop Chromium only: try Android Chrome Back and iOS swipe on a phone. Refresh then keep-leaving can cost one extra Back.

## PWA / Mobile
**Verdict: PASS**

**Checked** at 360, 768, 1280 with 40 parents (long, Urdu, unbroken names): entry, picker, counts, every status with reasons, confirm, progress, results, busy and no-answer, head-office row, single panel "valid until", expired-password login. After the fixes: sideways scroll 0, targets under 44px 0, no page errors.

**Fixed (layout)** in `parent-logins-board.tsx` / `parent-login.tsx`
- Unbroken names widened the list by 67px at 360.
- "Make logins" sat 5,100px down: now a sticky bottom bar.
- After a run the progress and slips card were off screen: now scrolled into view.
- "Has" broke as "H / as" on the single panel.

**Print** (Chromium PDF, 360px and desktop viewport): only slips, none split, min font 9pt, logo and dashed cut lines clear in grey.
- A4 portrait 8 per page (6 with very long names), Letter 6, A4 landscape 4, A5 4.

**Passwords:** gone after leave + Back and reload; not in storage, cookies or caches.
**App switch:** freeze/resume and tab change keep the slips. If the phone discards the tab or reloads it, they are lost; those rows show "Never signed in" and can be ticked again.

**For the lead / fss-frontend (not changed)**
- Android Back with slips on screen leaves without asking (known); the slips are lost.

**Runs** (own DB :5595 at 0021, APIs 8052/8053, web 3260, all removed)
- vitest 195/195, eslint 0, tsc 0; specs 32 + 35 8/8; mock `teacher-parent` + `shell` 47/47.
- Busy, no-answer and slow progress were made with a local proxy between web and API.

**Not tested:** real phone, Android/iOS print dialog (iOS Safari may lay out the sheet differently), installed app.
Screens: `docs/handoffs/screens/m2-class-parent-logins/` (throwaway passwords, no phone numbers)

## QA
**Verdict: READY FOR OWNER** (2026-12-26). No app code changed by QA.

**Scope checked (spec 36, reviewed; 35; pytest):** 33 parents in 4 requests, one row per guardian, result per row; second run and direct API leave active accounts alone; lost slip; dropped connection; two office users (one password per parent, `changed`); busy 503 resend; 600/hour stops with nothing extra written; expiry text, old tokens 401, new password; moved, disabled, other branch, other roles; teacher, accountant, parent, anonymous, other school, flag off, module off refused; no session, empty section; Back asks, passwords gone after leaving; same name and phone in two schools; 33 slips on 5 A4 pages; no side scroll at 360.

**Runs** (private stack at 0021, this worktree's code, API direct to Postgres)
- API pytest (full, in Linux with PDF tests): 320 passed, 0 failed, 0 skipped. ruff, format clean; mypy clean after the fix below.
- vitest 195/195; eslint 0; tsc 0; generated client up to date; mock e2e 89/89.
- Spec 36 alone 13/13. API-mode full suite (36.0 min): 268 passed, 3 failed, 3 skipped, 1 did not run.
- The 3 failures were my setup: specs 29/30 need `QA_PSQL=<container name>` (32-36 need a psql command); spec 24 needs one fee check run (no worker here). Rerun of 24, 29, 30 with that: 14/14.
- Still skipped: lockout (`QA_LOCK_EMAIL`), platform-down, API-down (need a stopped service).

**Findings**
- Medium, fixed by QA (test file only): mypy failed at `tests/test_parent_logins.py:469` (reused variable), so CI `make lint` would fail. Renamed to `same`.
- Low, open, fss-frontend: with no current session, open `/admin/students/parent-logins?section_id=<id>`. Expected: "Set a current academic session in School settings first" (`acd.err.noSession`). Actual: "We could not load this page. The school's server did not answer." (API answers 409; `parent-logins-page.tsx` uses `LoadProblem`). Does not block. **Fixed by the lead after QA** (known reason shown); tsc, eslint, vitest pass, not yet seen in a browser: check in the next QA run.
- Low, tests: `QA_PSQL` means two different things across specs (see above).

**Not tested:** real phone; Android/iOS print dialog and Back gesture (the PWA note says Android Back may leave without asking and lose the slips); installed app; PgBouncer in this run (earlier agents used it); production load.

**How to try it** (after the lead applies `0021` to dev and runs this branch)
1. In the Super Admin console turn the feature `parent_portal` on for Al-Noor (it starts off).
2. `http://localhost:3000/login?school=al-noor`, login `admin` / `fss-dev-pass-2026` (seed account).
3. Students > Parent logins > pick a class section > Show parents > Make logins > Yes, make them > Print slips.
4. Sign in as one parent with the slip's username and password, change the password, see the children.
5. Back on the office page reload the list: that parent is "Active". Slips are gone after leaving the page.
