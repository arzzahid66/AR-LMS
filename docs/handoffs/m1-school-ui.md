# Handoff: M1 slice 5, school admin screens (users, roles, branches, sessions)

- **Milestone:** M1
- **Branch:** feature/m1-auth
- **Feature flag:** none (core admin, like slices 1–2)
- **Goal (one line):** a school admin can manage users, roles, branches and academic sessions from the school portal, and every menu/button follows the signed-in user's permissions.
- **Status:** backend n/a · frontend ☐ · pwa-mobile ☐ · security ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-23)
- **API already exists** (slice 2, `docs/handoffs/m1-roles.md`): `/api/v1/users*` (list/get/create/disable/enable, assign/remove role with optional branch), `/roles*` (list/get/create/rename/set permissions/delete), `/permissions`, `/branches*` (list/get/create/update incl. `is_active`), `/academic-sessions*` (list/create/update/set-current), `/auth/me` (roles, permissions, `allowed_branch_ids`). Generated client: `packages/api-client/src/schema.d.ts`. No backend change planned; if a real gap appears, write it under "Notes for backend" and stop, don't patch `apps/api`.
- **Screens (API mode; keep mock mode working for the prototype e2e):** under the admin area's Settings (`/admin/settings/...`, replace the `[section]` placeholder for settings):
  1. Users: list (search, paging if the API pages), create (username, name, roles + branch; show the temp password once, copy button as on the platform create-school screen), detail (roles with branch, assign/remove, disable/enable).
  2. Roles: list (system roles marked, not renamable/deletable), create, rename, permission matrix grouped by area (`view`/`manage` checkboxes), delete custom role.
  3. Branches: list, create, edit name/details, activate/deactivate.
  4. Academic sessions: list, create, edit, set current (one current).
- **Permissions drive the UI:** nav items and buttons come from `/auth/me` permissions (e.g. hide Settings → Users without `users.view`; hide create/edit without `*.manage`). Branch pickers offer only `allowed_branch_ids` (or all when the user has all-branch scope). The server is still the authority: show its 403/404/409 messages (escalation, last-admin, self-change) as friendly errors, never crash.
- **Reuse** existing patterns: server actions with `requireApiMode()` (refuses platform host / forwarded actions), zod schemas, `form-bits.tsx`, `form-state.ts`, `messages/en.ts` for every string, 360px layout. No new libraries.
- **Out of scope:** student/staff profiles (M2), audit history screen for schools (owner said no), email/SMS invites, Urdu strings, any platform console change.
- **Known data notes:** seeded `accountant-main` lacks `branches.view` (its Settings should hide Branches, that's correct). Principal may grant/remove admin today (pending owner decision, don't change behaviour).
- **Tests:** frontend adds vitest for schemas/permission helpers and an API-mode spec `apps/web/e2e-api/06-school-admin-api.spec.ts` (admin creates user + role + branch + session; principal/accountant see only what they may; another school's ids give 404). Run only the specs for changed screens; QA runs the full suite.

## Frontend
### Verdict: READY for fss-pwa-mobile. lint clean, typecheck clean, vitest 93 passed (new `lib/school/school.test.ts`), mock e2e `admin.spec.ts` + `shell.spec.ts` 54 passed, new `e2e-api/06-school-admin-api.spec.ts` 9 passed. Not committed. No apps/api change.
- **Routes (API mode only; flag: none, core):** `/admin/settings` (hub), `/admin/settings/users` (+`/new`, `/[id]`), `/roles` (+`/[id]`), `/branches` (+`/[id]`), `/sessions` (+`/[id]`). Mock mode: `/admin/settings` still shows the old placeholder; the sub-routes are 404 there.
- **Who sees what:** any school user whose `/auth/me` permissions include one of `users|roles|branches|sessions .view` gets the "School settings" button on `/home` and the Settings menu; each tile needs its own `.view`; create/edit/delete/disable buttons need `.manage` (branch create also needs all-branch scope). Users with no settings permission (accountant, accountant-main, parent) are sent back to `/home`. Admin, principal see all four.
- **Shell:** `(admin)/layout.tsx` now has an API branch (`requireUser`, menu = Home + Settings, sign out = `logout`); `AppShell` got an optional `menu` prop. `/admin` in API mode redirects to settings (the dashboard is mock data).
- **Pattern:** server actions in `lib/school/actions.ts` (`requireApiMode`, zod again, `callWithAuth` via `lib/school/api.ts`); API refusals (escalation, self change, last admin, role in use, duplicates) mapped to friendly text in `lib/school/errors.ts`, unknown ones shown as "The school's server refused this: ...". Other school's ids / non-UUIDs give "Page not found". Strings: `sch.*` in `messages/en.ts`.
- **Temp password:** the API takes an admin-chosen password, so the server action generates one (`Xk7m-Qp2w-Rt9n`, `crypto.randomInt`), shows it once with a Copy button, never stores it.
- **Role keys:** the API needs a key; it is derived from the name (`Front Desk` -> `front_desk`); a clash shows "a role with a similar name exists".
- **Destructive buttons** (disable user, remove role, delete role, deactivate branch) use tap-twice confirm, no browser dialogs.
- **Open locally:** `make dev && make migrate && make seed`, `pnpm --filter web build && pnpm --filter web start -p 3200` with `API_URL` + `FSS_DEV_TENANT_HEADER=1` + `FSS_ENV=local` (see playwright.api.config.ts). Visit `http://localhost:3200/login?school=al-noor`, sign in `admin` / `fss-dev-pass-2026`, tap "School settings". `principal` sees the same; `accountant` and `accountant-main` do not.
- **Notes for backend / lead (no change made):** (1) `User` has no display name, only username, email, phone, so the create form has no "name" field. (2) No single-session GET: the session detail page reads the list and finds the id. (3) No branch GET problems found. (4) `BranchUpdate.address` null means "unchanged", so the edit form sends "" to clear an address. (5) Principal can still grant admin (owner decision L1, unchanged). (6) Users list is not paged (API returns all); search is done on the server page.
- **Test data:** spec 06 creates a branch, role (renamed, not deletable while in use), session (made current in al-noor, which changes the dev "current" session), and a user per run; no delete API, so clean up with SQL or reseed if needed.
- **For fss-pwa-mobile (360px):** check new-user form -> temp password card (Copy button, long code wraps), permission matrix table (checkbox tap size 44px, area names wrap), user detail role cards + Add role selects, tap-twice confirm buttons, settings hub tiles, date inputs on a real phone, and that the Home / Settings menu pill row scrolls. 360px no-sideways-scroll is already asserted on hub, branches, role detail and the temp-password card.

## PWA / Mobile
### Verdict: PASS. No layout or touch fixes were needed, and I changed no app code.
- **Screens checked** (admin, al-noor, API mode): `/admin/settings` hub, users list, users/new, user detail, roles list, role detail (permission matrix), branches list and detail, sessions list and detail.
- **Sizes:** 360x800, 390x844, 768x1024 and 1280x800. No screenshots were taken because nothing was wrong.
- **Spec:** new read-only `apps/web/e2e-api/07-school-mobile.spec.ts`. It signs in and visits each screen at all four sizes. It flags any horizontal overflow at any size, and any interactive element in `main` or `header` smaller than 44px (checking the wrapping label too) at 360 and 390.
- **Run:** `pnpm exec playwright test -c playwright.api.config.ts 07-school-mobile`. 1 passed, 0 failed. The report was empty: no sideways scroll on any screen at any size, and no touch target under 44px at 360 or 390.
- **Already covered by spec 06:** the temp-password card (long code wraps, no overflow) and the 360px no-scroll check on the hub, branches and role detail.
- **Not checked** (needs a real device or is out of scope): native date picker on a real phone, the Home/Settings pill row scrolling by touch, and the tap-twice confirm flow (covered by spec 06 logic, not by touch).
- **Not applicable to this slice:** manifest, service worker and push were not touched. Urdu and RTL are out of scope (owner said no Urdu strings yet).
- **Sent back:** nothing.

## Security
### Verdict: PASS. No critical or high findings. I changed no app code.
- **Server actions** (`lib/school/actions.ts`): all 15 actions call `requireApiMode()` first (:30), which refuses mock mode, the platform host and `x-action-forwarded`. Every id is checked as a UUID (`asId`) and the forms are re-validated with zod on the server. `setRolePermissions` filters keys with `^[a-z]+\.(view|manage)$`. Redirects go only to fixed `/admin/settings/...` paths. Nothing is logged: no `console.*` in lib/school, components/school or (admin). Tokens stay in httpOnly cookies through `callWithAuth`.
- **Temp password** (`lib/school/temp-password.ts`): built with `crypto.randomInt` (no bias) from 12 characters of a 55-character alphabet, about 69 bits. It is returned once in the action state, shown on the success card and never stored. On failure `values` echoes only username, email, phone, role and branch, never the password.
- **The API enforces everything** (`apps/api/app/iam.py`, `api_v1.py`). Each list, get, create, update or delete endpoint uses `guard("<area>.view|manage")`. Branch create is `school_wide=True`, and (de)activating a branch needs all-branch scope. `assign_role` checks `can_grant(permissions, branch_id)`. An unknown or other-school role or branch gives 404 under RLS. The UI gating is cosmetic only: hiding a button cannot widen access.
- **Cross-school ids:** pages check UUIDs, and the API returns 404 under RLS, so `LoadProblem` shows `notFound()`. Spec 06 covers city-grammar ids on the al-noor host and the switch between schools. Actions with another school's ids get the same 404 from the API ("This item no longer exists").
- **Layout / AppShell:** the API branch calls `requireUser` and builds `menu` from fixed hrefs with i18n labels, with no user input. The platform host already serves 404 for `/admin` (`proxy.ts`). The `requireUser` next path is built from fixed paths plus a validated UUID, and `/auth/refresh` uses `safeNextPath`. No open redirect found.
- **XSS:** no `dangerouslySetInnerHTML`. Search `q` is trimmed and capped at 100 characters, then rendered by React with escaping.
- `pnpm audit --audit-level high`: no known vulnerabilities. `.env` and `.env.*` are git-ignored (`.gitignore:2-3`).

**Findings (none block):**
- **low** `lib/school/actions.ts:42` with `errors.ts:1`: an unknown 400/403/409/422 `detail`, or a FastAPI validation `msg`, is shown verbatim ("The school's server refused this: ..."). Scenario: a future API error that puts internal text or an input value in `detail` would reach the user. Today's messages are fixed English strings and Pydantic `msg` leaves out the input, so there is no leak now. Fix (fss-frontend, optional): show raw detail only for 4xx `invalid`, cap it at about 200 characters, and keep the API's rule of no internals in `detail` (fss-backend).
- **low (UX, not authZ)** `users/new/page.tsx:17`, `users/[id]/page.tsx:27`: the branch picker uses `me.allowed_branch_ids`, which is the scope across all of the user's permissions, not the `users.manage` scope. A user with all-branch `students.view` but `users.manage` at one branch is offered every branch and "All branches". The API then refuses with "cannot grant access you do not have", shown as a friendly error. Fix (fss-backend, later): expose scope per permission in `/auth/me`, or add `manage_branch_ids`.
- **low (pre-existing, slice 2)** `apps/api/app/iam.py:275`: `GET /users` is not limited by branch, so a branch-scoped `users.view` holder sees every user in the school with unmasked email and phone (users have no branch today). This stays inside one school, not across schools. Owner decision: should branch-scoped staff see all users, and should phone be masked (R8)? Owner (lead) to decide; fss-backend implements.
- **info:** `apps/web/pw.manual.tmp.config.ts` is an untracked scratch config with no secrets. Delete it before committing (lead). The e2e specs use the seeded dev password only.

## QA
### Verdict: READY FOR OWNER. No app bugs found. I changed tests only (new spec 08), nothing committed.
- `make test`: API 131 passed; web unit 93 passed. `make lint`: clean (exit 0). `make e2e` (mock): 89 passed, 0 failed.
- `pnpm e2e:api`, whole suite 00-08 (after targeted SQL reset: truncate users/tokens, `make seed`): **74 passed, 3 skipped** (opt-in: lockout, platform-API-down, API-down), 1 failed. The 1 failure was my own new spec 08 (a race in the test: it did not wait for the admin login before `goto`). Fixed in the spec; re-ran `pnpm e2e:api 08-school`: 3 passed. I did not repeat the 6-minute full run, because nothing else changed (spec-only fix); the other 74 passed in the full run.
- New `apps/web/e2e-api/08-school-owner-flow-api.spec.ts` (3 tests) covers the part spec 06 lacked: admin creates a role (Fees view only) and a user; the new user signs in with the temp password, is blocked until the password is changed, the old temp password is then refused (401) and the new one works; the new user sees no "School settings" and all five `/admin/settings/*` deep links go back to `/home`; admin disables the user (API login not 200, portal login refused), enables again, login works.
- Already covered by 06/07 and passed: branch + role with permissions + session created, session set current (exactly one current), user detail shows role and branch, temp password shown once (not on detail page or list), no sideways scroll at 360px, own account and system roles are protected, role in use cannot be deleted, accountant and accountant-main have no settings, principal sees all four areas, city-grammar ids on the al-noor host give "Page not found", school switch shows its own data only; 07 mobile (360/390/768/1280, 44px targets).
- Bugs: none. Notes (not blocking, from security): branch picker offers branches by overall scope, not `users.manage` scope (API refuses safely); `GET /users` not branch-limited (owner decision pending).
- Test hygiene (low): the API suite is not re-runnable back to back (same as the last slice); reset first. `audit_stamp` blocks plain SQL DELETE on roles/branches/sessions (needs `app.user_id`), so old "E2E ..." / "QA ..." sessions, branches and roles remain in al-noor dev data; harmless. Current session in al-noor is now an "E2E ..." one.
- Cleanup: users truncated and re-seeded (all seeded users are fresh, `teacher` and others must change password again as per seed); no servers left running (the Playwright web server stopped itself; the Docker stack was already up and was left as it was).

### How to try it (for the owner, Roman Urdu)
1. `make dev`, `make migrate`, `make seed`, phir web start karo (`pnpm --filter web build` aur `start -p 3200`, API_URL + FSS_DEV_TENANT_HEADER=1 + FSS_ENV=local ke saath, jaisa playwright.api.config.ts mein hai).
2. Browser mein `http://localhost:3200/login?school=al-noor` kholo. Login: `admin` / `fss-dev-pass-2026` (seed file wala test account).
3. Home par "School settings" dabao. Wahan Branches, Roles, Academic sessions aur Users hain.
4. Pehle branch banao, phir role (permissions tick karke Save), phir session banao aur "Set as current" dabao. Phir Users > New user: username, role aur branch chuno. Temp password sirf ek baar dikhega, Copy kar lo.
5. Naye user se alag browser/incognito mein login karo: password change karna zaroori hoga, aur wo sirf apne role ki cheezein dekhega (Settings nahi, agar role mein nahi).
6. Admin se user detail mein "Disable user" (do baar tap) karo: us user ka login band. "Enable user" se wapas chalu.
7. `principal` ko Settings dikhti hai; `accountant` ko nahi. `?school=city-grammar` par al-noor ke ids "Page not found" dete hain.
