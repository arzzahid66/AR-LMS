# Handoff: M2 parent logins

- **Milestone:** M2 (parent accounts)
- **Branch:** feature/m2-parent-login (on feature/m2-import)
- **Feature flag:** `parent_portal` (new, off for every school; dev seed switches it on for the demo schools)
- **Goal (one line):** the office gives a guardian a login, and the parent signs in on the phone and sees their own children, and only them.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☑ · qa ☐ · owner ☐

## Scope (lead, 2026-12-25)
**Office (`students.manage` in a branch of the family):**
1. On the student's page, per guardian: login state (none / active / disabled, username, last sign-in, "must change password"). View-only users see the state only.
2. **Create login:** the server suggests the username (guardian phone as digits, e.g. `03001234567`; if there is no phone or it is taken, one built from the family number); the office may change it. The server generates the temporary password, shows it once with a copy/print slip (school name, portal address, username, password), never stores or logs it readable. First login forces a change (existing flow).
3. **New temporary password**, **disable**, **enable**. A new password or disable signs the parent out everywhere (as the existing user disable does).
4. The new user gets exactly the system role `parent`. These routes never touch a user who holds any other role, or a guardian whose family is outside the caller's branches (404, as for other family data). `users.manage` is not needed.

**Parent (role `parent`, linked by `guardians.user_id`):**
5. `GET /api/v1/parent/children`: own children only, through `student_guardians` of guardians with this user id: name, admission no, class, section, branch, status. No other guardian's phone or CNIC, no staff data, no siblings who are not linked.
6. Web `/parent` in API mode: home with child switcher, the child's class card; more/profile with change password and sign out. Empty state if no child is linked. Screens without data yet (fees, attendance) are not shown in API mode; the prototype in mock mode stays as it is.
7. A parent who opens `/admin` or `/teacher` goes to `/parent`; every office API answers 403/404 to a parent.

**Rules:** deny by default: linking is by `student_guardians`, never by name or phone. A user can have several guardian rows only in the same school (family split); list all their children once. Flag or module `students` off: parent API 403, web shows the existing "not available" page. Every change audited.

**Out of scope (next slices):** logins for a whole class at once with printed slips, attendance and fees for parents (M5), push notifications, leave applications, OTP/SMS, a staff member who is also a parent using one login (they get a second login), student logins, parent editing their profile.

**Please check, backend:** do admission, "add guardian" and CSV import always write `student_guardians` for every child of the family? If a sibling can end up without a link, say so and handle it. Is one guardian ↔ one user enforced by the DB?

## Backend
**Verdict: done, ready for security/frontend.** One step is left for the lead: migration 0019 is NOT on dev (see Open).

**Answers**
- Siblings can lack a link: "add guardian" links one child only; admission into an existing family links the NEW child to old guardians, but a guardian typed there does not reach older siblings (CSV import likewise). Nothing is auto-linked (deny by default): the login state lists `unlinked_siblings`, and the office links them one by one.
- DB: a guardian row has one `user_id` (same school by composite FK), so at most one user per guardian. One user on several guardian rows is allowed (family split), so no unique index. A login is created under a guardian row lock.

**Endpoints** (office: `students.view`/`students.manage`; all need module `students` + flag `parent_portal`; prefix `/api/v1`)
- `GET /students/guardians/{gid}/login` -> `GuardianLogin {guardian_id, state: none|active|disabled, username, must_change_password, last_login_at, suggested_username, manageable, children[], unlinked_siblings[]}`; child = `{id, admission_no, first_name, last_name, status}`. View-only: username/dates/suggestion null, `manageable` false.
- `POST .../login` `{username?}` -> 201 `{login: GuardianLogin, temporary_password}`; 409 `{detail:"username already taken", suggested_username}`; 409 `{detail}` already has a login / parent role has permissions; 429 (100 new logins/hour per office user).
- `POST .../login/reset-password` -> 200 `{login, temporary_password}`; `.../disable`, `.../enable` -> `GuardianLogin`. 403 if the account holds any other role; 409 if no login.
- `POST /students/{student_id}/guardians/{gid}` -> `StudentDetail` (link a sibling of the same family; idempotent).
- `GET /parent/children` -> `[{id, admission_no, first_name, last_name, status, branch_name, class_name|null, section_name|null}]`; role `parent` only.
- Changed: `PUT /roles/{id}/permissions` answers 403 for any permission on the `parent` role.

**Behaviour:** reset/disable bump `token_version` and revoke refresh tokens. Temporary password (`xxxx-xxxx-xxxx`) is in one `no-store` response, stored as argon2 only. A removed link hides the child at once; inactive/alumni children stay listed with `status` (class null if not enrolled). Flag or module off: 403, but the parent can still sign in.

**Files:** `modules/students/parents.py` (new), `core/users.py` (new), `core/{rbac,permissions}.py`, `auth.py`, `iam.py`, `main.py`, `migrations/0019_parent_portal_flag.py` (flag row, `off`), `scripts/seed_dev.py`, `packages/api-client` (regenerated).

**Frontend:** login card per guardian on the student page (+ slip from tenant name, portal address, username, password; "Link" for unlinked siblings); `/parent` from `/children`; redirect when `/auth/me` roles = parent; "not available" on 403.

**Seed:** `make seed` sets the flag to pilot for both demo schools and links user `parent` to one al-noor guardian.
**Tests** (own Postgres 16, port 5561): 12 files (new `test_parent_logins.py`, auth, roles, guards, openapi, isolation, students, import, modules, platform, hosts): 174 passed, 1 failed (route-guard test did not know `/parent`; fixed), rerun modules + parent 18/18. ruff, format, mypy clean. No new table, so the leak table list is unchanged. Full suite not run.

**Security, look at:** (1) a manager in ONE branch of a family can reset the parent's password and so see its children in other branches (as scoped); (2) phone as username lets anyone who knows it trigger the lockout; (3) the 429 count is approximate under parallel requests; resets are not limited.

**Open:** the m4-reports worktree also has a revision `0019` (`platform_student_counts`, after 0018). Dev is at 0018. Renumber one of them BEFORE either reaches dev, else alembic skips the second; then `make migrate && make seed`. A parent with guardian rows in two families gets two logins (no merge).

## Security
**Verdict: PASS** (re-check of P1-P6 at migration 0019a; first check was BLOCK on P1 and P2). No critical or high left in the API. S1 and S2 below must be done before a public deploy. Own Postgres + PgBouncer (pool 20), real uvicorn, busy PC. `[R]` reproduced, `[C]` read only. Web read only in part (login and parent actions); its unlink button and admission warning were not there yet.

**Closed**
- **P1 [R]** Principal of branch 2, father also linked to a child in branch 1: create, reset, enable and link answer 403 "ask the head office"; disable works; head office can enable. State shows `needs_head_office` and only the own branch's child.
- **P2 [R]** 30 parallel resets: 3 done, 27 x 429; another school's student list at most 0.34 s (was 19-27 s; idle 0.2 s).
- **P5 [R]** 100 parallel anonymous logins: other list at most 0.73 s (was 11 s), 44 x 401, 56 x 503, no 500.
- **P3 [R]** Status, text and header names are the same for unknown, wrong and locked, also with the right password. Timing still differs, see S3. Locking a parent out on purpose stays possible (accepted; an office reset clears it).
- **P4 [R]** Unlink: other branch 404, other school 404, view-only 403, parent 403, no token 401, flag off 403, last guardian 409, second time 404. Primary passes to the other guardian. Six pairs of parallel unlinks: always one 200, one 409, one primary guardian left. The parent's open session loses the child on the next request.
- **P6 [R]** 12 password changes against an office reset: the office password worked every time, the other one never.

**New surface, fine**
- DELETE grant on `student_guardians` [R]: RLS enabled and forced, one policy for all commands. As `fss_app` with school B's context, deleting school A's links removed 0 rows; without context 0 rows. The audit entry has the actor and the old row.
- `family.has_parent_login` [R]: a family only in another branch, or in another school, is not found by name or phone, so nothing leaks. View-only users in the branch see the flag; they see the login state anyway.
- `body.py`, `tenancy.py`, `auth.py` [C]: second transactions authenticate again, lock the user and compare hash and version. Any signed-in user, a parent too, can make the server compute one hash per reset request before the permission check; one at a time per user, so low.

**Which address does the login cap see?**
- **Through our web: always the Next.js server.** It sends only the school's host, no client address [C]. So 20 waiting is the cap for a whole school, and `audit_log.ip` holds the web server's address.
- **One school [R]:** 25 parallel bad logins from one address kept that school's own users out (5 of 5 tries 503); school B signed in 5 of 5. A busy morning at one school does not stop others; there, about 8 sign-ins a second got through on this PC, the rest see "busy".
- **All schools [R]:** the 20 is counted per school, not per address overall. One address with 240 connections over 11 other real schools filled the total of 200: an untouched school got 503 on 2 of 3 sign-ins, the third took 4 s. Made-up host names do not work (6 of 6 fine). People already signed in are not affected.
- **Faking it [R]:** uvicorn believes `X-Forwarded-For` from 127.0.0.1 by default; my fake address landed in `audit_log.ip`. From another peer (Docker network) it is ignored [C]. So if web or proxy runs on the API's own machine and passes the header on, a client can fake it.

**Open**
- **S1 medium, before a public deploy (fss-backend + lead):** count the address over all schools too; have Next.js pass the visitor's address as set by our edge; trust it only from that peer (`--forwarded-allow-ips`, edge overwrites the header); keep the API port private. Only then does the cap hit the attacker and not the school.
- **S2 medium, before a public deploy (lead):** per-IP limit on sign-in at the edge (Caddy/Vercel). The login POST goes to the web server's `/login`, so limit there, not only on `/api/v1/auth/*`.
- **S3 medium, before the pilot (fss-backend):** a wrong password for a real user takes a second transaction, an unknown name does not: median 0.26 s against 0.17 s, hardly overlapping (16 tries each, direct to the API). A few tries still tell whether a phone has an account. Do the same second transaction (no change) for unknown and locked users.
- **P7 low, P8 low:** stay open, not blocking. Temporary passwords never expire; a disabled login can be re-enabled by any manager of all its branches; a guardian edited into another person keeps the login.
- Low [C]: `POST /users` and platform login still hash while connected (known, office/platform only).

**Runs:** own probes 3 groups passed, 0 failed; `test_auth.py` 30 passed, 0 failed; short load runs. Not run: full suite, web tests, dependency audit. **Next check:** the web unlink and admission warning by fss-qa; S1-S3 when done.

## Frontend
**Verdict: done, including the screens for the P1-P6 fix; ready for fss-pwa-mobile and QA.** Flag `parent_portal` (module `students`). Nothing committed.

**Screens**
- Office, `/admin/students/[id]`, per guardian: state, create (username editable, 409 gives the new one), one-time password panel (copy, print slip, warns before leaving), new password / disable / enable with confirm, link sibling with confirm. `students.view` only: state. Flag off: no login block.
- `can_reset` shows create / new password / enable; `needs_head_office` disables them and the link buttons and says why; Disable follows `manageable`.
- "Remove <guardian> from this student" (`students.manage`, hidden when only one): confirm names both, says when the parent stops seeing the child and when the main contact passes on.
- Admission with a chosen family that has a parent login: warning. It names no guardian (`FamilyOut` only has a yes/no).
- Parent, `/parent` (child switcher, class card, left/inactive status, empty state) and `/parent/more`. Fees and attendance stay 404 in API mode. Flag/module off: "not available" + sign out.
- Parent-only logins go from `/home`, `/admin`, `/teacher` to `/parent`; parent + staff goes to the office home. Mock prototype unchanged.
- Auth: one login text for 401; no 429 branch any more; 503 says "busy" on login, change and reset password; a 401 on a reset link says the link is no longer valid.
- The password lives only in the action response and component state. No service worker or client cache holds parent data.

**Runs** (own Postgres 5562 at head incl. `0019a`, APIs 8062/8063, web 3232, 1 worker; all stopped now)
- vitest 188/188; eslint 0; tsc 0.
- On the fixed backend: spec 32 4/4; auth-api (with "a locked account looks like a wrong password"), auth-isolation, 09, 10, 11: 25 passed, 0 failed.
- Before the fix, not rerun: shell, 06, parent cases in 14, 15, 19, 22, spec 17 (21/21), mock `teacher-parent` + `shell` (47/47).
- Not run: auth-api "forgot password" (reads the API container's log), other e2e-api specs. No test for the 503 texts.
- Changed expectations in specs 14, 15, 17, 19, 22, auth, auth-isolation (parent lands on `/parent`; new login text).

**Try it:** `make migrate && make seed` (dev needs `0019a`, lead applies it), `pnpm dev` with `API_URL`; `http://localhost:3000/login?school=al-noor`, `admin` or `parent` / `fss-dev-pass-2026`.

**For fss-pwa-mobile (360px):** guardian card (panel, confirms, remove button, long names), print slip from a phone browser, `/parent` with 3+ children, `/parent/more`, first sign-in to password change to `/parent`, back button after sign-out. Browser Back is not caught by the leave warning.

## Backend (fix P1-P6)
**Verdict: fixed, ready for security re-check.** `0019a_unlink_guardian` (after 0019, single head; grants DELETE on `student_guardians`) is **NOT applied to dev**; the lead applies it after security. The other worktree's 0020 goes on top of `0019a`.
- P1: create, reset, enable and link need `students.manage` in the branch of every child of the login (all its guardian rows), else 403 "this parent has children in another branch: ask the head office". Disable needs one branch.
- P2: create/reset take a turn with no DB connection (`GATE`: one per office user, 3 in line else 429; 2 at once; 503 after 10 s) and hash first. 100 passwords per user per hour, counted in `number_sequences`.
- P5: login, change-password, reset-password queue with no DB connection (`core/gate.FairQueue`: 4 at once, 2 per school; waiting per address 20, per school 40, total 200; else 503 + `Retry-After`); no connection during argon2.
- P3: locked = wrong password = unknown user: 401 "incorrect username or password, or too many tries". School login no longer answers 429. Platform login unchanged.
- P4: `DELETE /students/{sid}/guardians/{gid}` -> `StudentDetail` (manage in the child's branch, audited). Only guardian: 409; removing the primary promotes the oldest other. `family.has_parent_login` in student detail and family search.
- P6: change-password and reset link lock the user and re-check; an office reset wins (401).

**Client (regenerated):** `GuardianLogin.can_reset` (show create/reset/enable), `needs_head_office` (disable those and say why), `manageable` (show disable; false = other roles). **Web must:** treat login 503 as "busy, try again"; replace the 429 "locked" branch in `lib/auth/actions.ts` with the neutral 401 text.

**Measured** (own PG + PgBouncer, busy PC), other school's student list, max, before -> after:
100 anonymous logins 26.7 s + 11x500 -> 1.9 s; 200: 37 s + 96x500 -> 4.9 s; 30 resets 7.0 s -> 0.3 s; 100 resets 98 s -> 0.5 s. No 500s after; overflow logins get 503.
**Tests:** 184 passed, 0 failed (auth, parent, roles, guards, openapi, module flags, hosts, isolation, students, import, modules, platform, body limit); full suite not run. ruff, mypy clean; `make gen-client` run.
**Known:** behind a proxy all of a school's parents share one address, so 20 waiting is the school's cap; limits are per process; `POST /users` and platform login still hash while connected; a guardian unlinked from their only child is on no student page (relink from a sibling's).
**S3 fixed:** every failed login now does one verify, two transactions and the same statements (`auth.py` `_login`); unknown, locked and disabled match no row, so no `users` or `audit_log` rows. Lockout and failed-login audit unchanged.
Median ms, own PG + PgBouncer, wrong password each, before (30 tries) -> after (80 tries): unknown 170 -> 220, wrong 236 -> 231, locked 155 -> 239, disabled 153 -> 241.

## PWA / Mobile
**Verdict: PASS** (two offline points below for the lead; neither leaks data)

**Checked** at 360, 768, 1280 with a long school name and long, Urdu and unbroken names: guardian card (no login, active, disabled, head office, other roles), password panel, close/reset/disable/link/unlink confirms, admission warning, login error, first password change, `/parent` (3 children), `/parent/more`, "not available". Sideways scroll 0, targets under 44px 0, no page errors.
- Print slip: one page, only the slip. Password not in the page after leave + Back or reload, nor in storage, cookies or caches.
- Shared phone: after sign-out, Back twice shows the login page with no names; the next parent sees only their own child. `/parent` is `no-store`; no service worker or Cache Storage.

**Fixed (layout)**
- Guardian name was cut to "M..." beside the pill and Phone button: the row now wraps (`student-detail-page.tsx`).
- Long names ran off the print slip at phone width (`globals.css`).
- "Remove ... from this student" looked like plain text: underlined (`unlink-guardian.tsx`).

**For the lead / fss-frontend (not changed)**
- Sign out with no network shows "Something went wrong"; the parent stays signed in and is not told so. On a shared phone it should say "You are still signed in".
- No service worker yet (Serwist is in PLAN, not built): offline, a loaded `/parent` still switches children, but More or a reload shows the browser's own error page.
- No bottom nav: the parent menu is the top row (2 items, fine at 360).

**Runs** (own DB :5593 at `0019a`, APIs 8050/8051, web 3250, all removed)
- vitest 188/188, eslint 0, tsc 0; spec 32 4/4 (1 worker); mock `teacher-parent` + `shell` 47/47.

**Not tested:** real phone, installed app (display mode could not be emulated), Android/iOS print dialog, the "busy" (503) login text.
Screens: `docs/handoffs/screens/m2-parent-login/`

## QA
**Verdict: READY FOR OWNER** (2026-12-25, `feature/m2-parent-login` at 92f11f7, lead's sign-out change included). No product bug found.
Own stack with a fresh DB (db 5597, APIs 8060/8061, web 3260/3261), one Playwright worker (e2e-api), two (mock). Dev stack not touched.

**Parent logins** (spec 32: 4, new spec 34: 9; 13 passed together on the last run)
- Create, slip, forced first password, children page, sibling link, unlink on an open session, disable/enable, reset ends the old session, view-only, one-branch manager with a child elsewhere, flag off, module `students` off.
- Parent: 114 office routes of the API refused; 24 office and teacher pages go to `/parent`; downloads give no CSV or PDF. Teacher: no parent pages, cannot create or change a login.
- Two schools, same phone and parent name: two logins, each sees only its child; other school's token 401, guardian id 404.
- Guardian who is also staff: gets another username, staff login untouched. Locked account: the plain message even with the right password; an office reset clears it.
- Double click and two tabs: one login, one working password. Admission into a family with a login: warning shown.
- "Server is busy" text on sign-in, change password and reset link (queue filled with a write lock on `users`); typed username kept; works afterwards.
- Offline sign-out (parent header, More, change password, office): alert, stays signed in; with network it signs out.
- Visual 360 and 1280 (parent home, guardian card): no defect, no console errors.

**Regression**
- All e2e-api files in three parts: 00-17: 134 passed, 1 skipped. 18-33 + auth/shell: 104 passed, 2 failed, 3 did not run, 1 skipped; after two spec fixes 31+33: 11 passed. Includes auth-api "forgot password", account lockout, 29's 503 and spec 30.
- Skipped API-down cases run alone: 2 passed. Mock e2e 89, vitest 190, tsc, eslint clean. Full API pytest: the lead's.
- The two failures, both in the specs: 31 expected "14102", the screen says "14,102" (only above 999 pupils); 33 one `socket hang up` from the platform API, no error or restart in its log, likely a reused idle connection (not proven), GET now retried.

**Not tested:** real phone, installed PWA, real print dialog, PgBouncer (Security did), more than one API process.
**Known and open:** S1, S2 (before a public deploy), S3 fixed, P7, P8. If the server is unreachable while the phone says "online", sign-out still shows the generic error (PWA note).

**Kaise try karein:** `al-noor` mein `admin` se login (password `apps/api/scripts/seed_dev.py`). Students -> koi student -> guardian ke neeche "Create login" -> password slip copy/print karein. Doosre browser mein us username se login karein: naya password maangega, phir sirf apne bachay dikhenge. Office se "Disable login" ya "Remove from this student" karke parent ka page refresh karein. Seed wala `parent` user bhi chalta hai.
