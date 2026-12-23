# Handoff: M2 core: classes, sections, subjects, students, guardians, enrollment, basic staff

- **Milestone:** M2 (demo sprint day 1; see `docs/demo-sprint.md`)
- **Branch:** feature/m2-academics
- **Feature flag:** module `students` (off for all schools; turn on for al-noor in `make seed` / via the platform console for the demo)
- **Goal (one line):** a school admin sets up classes and sections, adds students with their guardians, and enrolls them in the current session; a teacher can be a section's class teacher.
- **Status:** backend ☐ · frontend ☐ · pwa-mobile ☐ · security ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-23)
- **Final design, not demo code:** tables from `docs/DB-ARCHITECTURE.md` §6.2–6.3: `classes`, `sections`, `subjects`, `class_subjects`, `families`, `guardians`, `students`, `student_guardians`, `enrollments`, `staff`. Omit `teaching_assignments`, `duplicate_candidates` and any column we don't use yet, unless it is cheap and on the doc. Every table follows the AGENTS.md rules:
  - `tenant_id`
  - RLS enable + force
  - composite `(tenant_id, id)` keys/FKs
  - audit columns + trigger
  - added to the leak test
- **Branch scope:** classes belong to a branch, and students/staff/sections follow it. Use `allowed_branch_ids` like slice 2: an out-of-scope id gives 404.
- **Names are never unique.** `admission_no` is unique per school. It is auto-generated if blank (per-school sequence) and editable.
- **Permissions:** add catalog areas `academics.view|manage` (classes, sections, subjects), `students.view|manage` (students, guardians, enrollment) and `staff.view|manage`. Grant them to the seeded system roles sensibly: admin and principal everything; teacher `students.view` for their own sections only if cheap, otherwise just view; accountant `students.view`. Write what you chose in your section.
- **Module gate:** module `students` must be on for the school, otherwise these endpoints give 403/404 per the existing pattern. Code lives in `apps/api/app/modules/students/`.
- **API:**
  - CRUD for classes, sections and subjects.
  - Students: list with search, class/section filter and paging; create with guardian(s) and family in one call, so siblings share a family by picking an existing family; get; update; set status.
  - Enrollment in the current session: section + roll no; one row per student per session.
  - Staff: list, create and update, optionally linking an existing user.
  - Set a section's class teacher (a staff id).
- **Demo data:** extend `make seed` (dev only, idempotent) for al-noor:
  - 2 classes × 2 sections, ~30 students with guardians, and a teacher staff member linked to a teacher login that is class teacher of one section.
  - Turn module `students` on for al-noor.
  - Realistic Pakistani names.
- **Frontend (after backend):** API-mode screens in the admin area under `/admin/...`, matching the existing prototype's look where it exists (students list/detail/new already exist in mock mode; keep mock mode working). Screens:
  - Academics setup: classes, sections, subjects.
  - Students: list, search, add (one form: student + guardian + family pick + section), detail/edit.
  - Staff: list, add.
  - Menus come from `/auth/me` permissions plus the module flag.
- **Out of scope:** CSV import, duplicate review, 4-step wizard, parent logins, photos/uploads, promotion.
- **Tests:** backend pytest (CRUD, branch scope, other school 404, module off), leak test updated. Frontend vitest + API-mode spec `e2e-api/09-students-api.spec.ts`. QA runs the full suite once.

## Backend
**Verdict: DONE** (make test-api 137 passed, lint-api clean). Migration 0008, module `students` extended, seed, openapi + client regenerated.
- **Tables (0008, all RLS forced + audit trigger + composite keys, in the leak test):** `classes`, `sections`, `subjects`, `class_subjects`, `families`, `guardians`, `students`, `student_guardians`, `enrollments`, `staff`, plus `number_sequences` (per-school counters, no audit_log rows). `students` and `staff` carry `branch_id`; sections follow their class's branch. Omitted: `teaching_assignments`, `duplicate_candidates`, photo, shift/salary.
- **Gate:** all routes live under `/api/v1/students/...` (module `students` guard, 403 when off; `/auth/me` hides students/academics/staff permissions while it is off).
- **Endpoints** (prefix `/api/v1/students`; operationIds in the client):
  - Academics (`academics.view|manage`): `GET/POST /classes` (list is nested: sections with `student_count` + `class_teacher_name`, `subject_ids`), `GET/PATCH/DELETE /classes/{id}`, `PUT /classes/{id}/subjects`, `GET/POST /sections`, `GET/PATCH/DELETE /sections/{id}`, `PUT /sections/{id}/class-teacher {staff_id|null}`, `GET/POST /subjects`, `PATCH/DELETE /subjects/{id}`.
  - Staff (`staff.view|manage`): `GET /staff?q&branch_id&status&page&page_size`, `POST /staff` (optional `user_id`, auto `EMP-0001`), `GET/PATCH /staff/{id}` (PATCH `status` active/inactive).
  - Students (`students.view|manage`): `GET ""` (q, class_id, section_id, branch_id, status, page, page_size; returns `{items,total,page,page_size}`), `POST ""` (student + `guardians[]` + optional `family_id` for siblings + optional `section_id`/`roll_no` to enroll; auto `STU-000123` when `admission_no` blank), `GET/PATCH /{id}`, `PUT /{id}/status`, `PUT /{id}/enrollment {section_id, roll_no?}` (current session, upsert, auto roll no, 409 when section full/roll taken), `POST /{id}/guardians`, `GET/PATCH /guardians/{id}`, `GET /families?q=` (pick a family for a sibling; max 25).
- **Rules enforced:** out-of-branch or other-school id gives 404; duplicate admission_no / class name / roll no / employee no gives 409; deleting a class/section/subject in use gives 409; enrollment needs a current academic session (else 409) and an active student; class teacher must be active staff of the class's branch (422). Subject writes need `academics.manage` through an all-branches assignment (school-wide).
- **Permissions (catalog):** new areas `academics`, `staff` (they depend on module `students`; `AREA_MODULE` in `core/permissions.py`). Grants: admin + principal everything; teacher `students.view`, `academics.view` (plus attendance as before); accountant `students.view`, `academics.view`; parent/student none. The migration backfills these for existing schools. Not done: teacher limited to own sections (view is school/branch-wide for now).
- **Seed (`make seed`, idempotent):** al-noor (module `students` on) gets session 2026-27, 6 subjects, Main Campus Grade 5/6 x A/B (cap 40), 30 students in 24 families (every 5th is a sibling), father+mother guardians, 3 staff; staff `Nadia Iqbal` is linked to login `teacher` and is class teacher of Grade 5-A (Farhan Siddiqui: 5-B). Logins as before (`admin` / `fss-dev-pass-2026`).
- **Tests:** new `tests/test_students_api.py` (CRUD, siblings, capacity, search/paging, branch scope 404, role permissions, other school 404, module off), leak test extended (`test_academics_tables_are_isolated`), fixtures clean the new tables. Changed `test_modules_qa.py` to probe `/api/v1/students/x/y/z` (old `/students/x` is now a typed `{student_id}` route and answers 401 before 404 without a token).
- **Run:** `make migrate && make seed`; `make test-api`; `make lint-api`; `make gen-client`.
- **Frontend next:** use `listClasses` (nested sections) for the class/section pickers and the academics screen; student create is ONE call (`createStudent`) including family pick via `searchFamilies`; show menus from `/auth/me` permissions (`students.*`, `academics.*`, `staff.*`) + `modules`. Lists are paged `{items,total,...}`.
- **Security to look at:** `update_row` (SQLAlchemy Core UPDATE with column names from our pydantic models), `families`/guardians visibility for branch-scoped users (`_family_visible`), cnic/phone are PII in `audit_log` before/after (not redacted), branch-scope 404s in `_resolve_section`.
- **Known gaps:** no trigram search index (ILIKE scan; fine for demo scale); moving a staff member to another branch does not clear a class-teacher link; no guardian unlink/delete; `total` is 0 when the page is past the end; teacher-own-sections not enforced.

## Security (backend)
**Verdict: PASS** (no critical/high). Reviewed the uncommitted diff (migration 0008, `modules/students/*`, `core/permissions.py`, `auth.py` /me, seed, tests). Fix the medium items before the pilot school goes live; they do not block the demo.
- **Ran:** `pytest tests/test_students_api.py tests/test_tenant_isolation.py` 22 passed. Plus a temporary probe test kept outside the repo (19 attacks, cross-school and cross-branch): all were blocked except the items below.
- **Isolation OK:** all 11 tables have RLS ENABLE + FORCE and a `tenant_isolation` policy (`tenant_table`). FKs are composite `(tenant_id, x)`, and audit_stamp runs on every table (audit_log on all except `number_sequences`). Grants are minimal: no DELETE on students, guardians, enrollments or staff, and fss_platform gets nothing. The leak test covers all 11 tables plus a composite-FK insert across schools. Probe as school B, using school A ids: guardian GET/PATCH, add guardian, enroll, create student/staff in A's branch, `family_id` and `section_id` all gave 404. Class teacher = A's staff gave 422, and staff `user_id` = A's user gave 422. List filters with A ids returned nothing.
- **Branch scope OK:** `_resolve_section`, `_class_branch`, `_section_class` and `_staff` give 404 out of scope. Moving staff to a branch outside your scope gives 404, and so does enrolling into a far section. The class teacher must be staff of the section's branch.
- **`update_row` OK:** the table name is a literal, column keys come from `model_dump(exclude_unset=True)` of fixed pydantic models (unknown keys are dropped), and values are bound. Probe: PATCH with `branch_id`/`family_id`/`status` was ignored (200, unchanged). No string-built SQL anywhere; ILIKE params are bound.
- **Module gate / me OK:** every route sits under the `students` module router (403 when off, tested). `/auth/me` hides `students.*`, `academics.*` and `staff.*` through `AREA_MODULE`.
- **Escalation OK:** `iam.py` "cannot grant permissions you do not have" runs on `PERMISSION_SET`, so it covers the new keys automatically. Subject writes are `school_wide=True`.
- **number_sequences OK:** a single atomic `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` row-locks the counter. It is unique per `(tenant_id, key)`, and the tenant comes from the RLS default and WITH CHECK. A clash with a hand-typed number gives 409.

Findings:
- **M1 (medium) PII exposure to view-only roles.** `people.py:254-264` (`_guardians`), `:373` (`search_families`) and `:619` return guardian `cnic`, phone and email in full, and `medical_notes` too, to anyone with `students.view`. That includes teachers and accountants, and a teacher grant is school- or branch-wide (own-sections is not enforced). Probe: a teacher login read the guardian's CNIC `35202-...-1` in clear. Scenario: any teacher scrapes every parent's CNIC and phone through `GET /students?page_size=200` + `/students/{id}`. Fix (fss-backend): mask CNIC (`*****-*****67-1`) unless the caller has `students.manage` in that branch. Consider dropping `medical_notes`/`email` for view-only roles too. Teacher-own-sections stays a tracked gap for M3 attendance.
- **M2 (medium) Staff can be linked to any login.** `staff.py:82-89` `_check_user` and `:205`. A branch-scoped `staff.manage` user can link ANY school user to a staff record. Probe: a branch-0 principal linked the school admin's `user_id` (201). That takes the unique `staff_user_key` slot, and once `staff.user_id` drives teacher rights (own sections, attendance), it lets someone attach a login to a class-teacher record. Fix (fss-backend): require the user to have a role in that branch (or `users.manage` for the branch), and reject users that are already linked elsewhere with a clear 409.
- **L1 (low) CNIC and phone in audit_log.** Plain text in `before`/`after` for `guardians` and `staff` (probe: 1 row with the CNIC). The redaction arg already exists (0005). Owner decision needed: keep it for traceability, or redact `cnic` and show "changed". Keep audit_log readable by admin only.
- **L2 (low) Capacity race.** `people.py:440-451`: the capacity check is a read without a lock, so two parallel enrollments can go over the capacity by 1. Fix: `SELECT ... FROM sections WHERE id=:sec FOR UPDATE` before counting. The roll-number race is already safe (unique index gives 409).
- **L3 (low) Orphan families.** `_family_visible` (`people.py:322`) treats a family without students as visible to every branch. Today that cannot happen (create is one transaction), but a future family delete or unlink must keep this in mind.
- **L4 (low) Migration backfill.** 0008 adds `academics.view` to the existing teacher and accountant system roles even if a school edited those roles. This is acceptable pre-launch; note it for future backfills.
- **Hygiene OK:** `.env` is git-ignored; the seed refuses to run unless `APP_ENV=local`. No dependency changes in this diff, so the dependency audit was not re-run.

## Frontend
**Verdict: DONE** (API mode). lint clean, typecheck clean, vitest 101 passed (18 files, +1 file of 9 new tests), mock e2e `e2e/admin.spec.ts` + `e2e/shell.spec.ts` 54 passed, API e2e `e2e-api/09-students-api.spec.ts` 4 passed (360px). Mock mode unchanged: the mock screens for `/admin/students*` are still used when `API_URL` is not set.
- **Routes (API mode, admin area, menu built from `/auth/me` permissions; module flag `students` hides them because `/auth/me` drops the permissions when it is off):**
  - `/admin/students` (list: search, class/section/status filters, paging 20, cards on phone, table on desktop), `/admin/students/new` (one form: student + guardian 1 (+ guardian 2) + class/section + roll no; or add to an existing family), `/admin/students/[id]` (profile, class this session + move, guardians with tap-to-call, siblings + "add a brother or sister", edit, status change).
  - `/admin/academics` (classes with sections, student counts, class teacher picker, subjects per class, add/delete class, section, subject).
  - `/admin/staff`, `/admin/staff/new` (list + search, add with optional linked login, activate/deactivate).
  - Roles: need `students.view` / `academics.view` / `staff.view` (manage for forms). Seeded: admin + principal everything; teacher and accountant view only (Add buttons and forms hidden; `/admin/students/new` shows "No access"). `/admin/academics` and `/admin/staff` are 404 in mock mode.
- **Siblings:** no JS picker (the browser has no token). On `/admin/students/new` a GET search form lists families (`searchFamilies`) with "Use this family" links (`?family=<id>&fno=<no>`); the sibling link on a student page does the same.
- **Code:** `lib/students/{schemas,actions,errors}.ts` (zod = backend limits; actions use `requireApiMode`), `components/students/*`, strings under `acd.*` in `messages/en.ts`. `app/(admin)/layout.tsx` API branch now builds Students / Classes and subjects / Staff / Settings items from permissions and redirects to `/home` only when nothing is left.
- **Unchanged shared code:** `lib/school/*` only got two area labels. A user with students.view but no settings permission can now open `/admin/settings` (it shows the "no items" text; before they were redirected).
- **Try it:** `pnpm --filter web dev` with the API env, open `http://al-noor.localhost:3000/login`, sign in `admin` / `fss-dev-pass-2026`, then `/admin/students`, `/admin/academics`, `/admin/staff`. The seeded `teacher` must change its password on first login.
- **Known gaps:** guardian edit/unlink UI and extra student fields (blood group, medical notes, emergency contact) are not in the forms (API supports them); no teacher-own-sections view; family picker shows family no./phone/address only (the API search returns no guardian names); the generated `docs` not updated for Urdu.
- **For fss-pwa-mobile (360px, phone-first):**
  - Add-student form: length, keyboard types (tel / numeric), date input, errors visible near the field, submit button reachable.
  - Students list cards (name, admission no, class, guardian phone, status pill), filter form stacking, paging buttons.
  - Student detail: enrolment form, tap-to-call button, the two-tap confirm buttons (status change, delete).
  - `/admin/academics`: long page with many nested forms per class; check that it is not too heavy to scroll and that the delete chips on subjects are tappable (44px).
  - Menu row with 5 items scrolls sideways cleanly.

## Backend (fix after security)
**Verdict: M1, M2 and L2 fixed in apps/api. `make test-api` 139 passed, `make lint-api` clean.** The schema did not change, so `make gen-client` was not needed.
- **M1** (`modules/students/people.py`): callers without `students.manage` in the student's branch get masked guardian CNIC (`*****-*******-1`), phone (last 3 characters kept), email (`a***@domain`) and family `primary_phone`. Student `medical_notes` is returned as null. The response shape is unchanged. This applies to `GET /students/{id}`, `GET /students/families` and `GET /students/guardians/{id}`. For families and guardians the check is "manage in the branch of any of the family's students", and a family with no students counts as manageable.
- **M2** (`modules/students/staff.py`): on create and update, a `user_id` is accepted only if the user holds a role in the staff branch (or at all branches). A caller with `users.manage` in that branch skips this check. Otherwise the API returns 422 "user has no role in this branch". Already-linked users still give 409 through `staff_user_key`.
- **L2**: `_enroll` now runs `SELECT 1 FROM sections WHERE id = :id FOR UPDATE` before the capacity count.
- **Tests** (`tests/test_students_api.py`): `test_view_only_roles_get_masked_pii` (teacher masked, branch principal in the student's branch unmasked, other-branch principal gets 404) and `test_staff_user_link_needs_role_in_branch` (a custom `staff.manage`-only role is rejected for a user with no role in the branch and allowed for a user with one; a `users.manage` admin may link anyone).
- **Not done:** L2 has no concurrency test, so the lock is untested under parallel load. Searching families by guardian phone or name still works for view-only roles, so a caller could probe for a number even though the result is masked. Tell fss-security if that matters. L1, L3 and L4 are untouched.
- **For fss-frontend:** masked values arrive as normal strings with `*`, and `medical_notes` may be null for view-only roles. The student form should not send masked values back. PATCH is by field, so an untouched field is not sent.

## Security re-check
**Verdict: PASS** (no critical/high). M1, M2 and L2 are fixed on the endpoints they named. Two items are still open (medium M1b, low M2b); fix them before the pilot goes live. They do not block the demo.
- **Ran:** `pytest tests/test_students_api.py tests/test_tenant_isolation.py` 24 passed. Plus a probe kept outside the repo (teacher, a custom `staff.manage`-only clerk, 6 parallel enrollments): results below.
- **M1 fixed (detail, families, guardians):** for a teacher, `GET /students/{id}`, `/students/guardians/{id}` and `/students/families` return CNIC `*****-*******-1`, phone `****-****223`, email `a***@`, a masked family phone and `medical_notes` null. A teacher PATCH on a guardian gives 403. Searching families by CNIC finds nothing.
- **M1b (medium, open) Guardian phone is unmasked in the list.** `people.py:195` (`_ROW_SQL` `guardian_phone`) with `list_students` at `:219-249`. A teacher's `GET /students?page_size=200` still returns `guardian_phone` in clear for every student in scope (probe: `0300-1112223`). This was the original scraping path. Fix (fss-backend): when the caller lacks `students.manage` in the row's branch, return `_mask_tail(guardian_phone, 3)`. Owner decision: if teachers must be able to call parents, keep it and record that in RULES.
- **Family search by phone (backend open note): low, accept.** A view-only user can confirm that a phone or name belongs to a family in their branches. They learn no more than the list already shows them (student names, plus the phone until M1b is fixed). After M1b this is only a "does this number exist" check inside the caller's own branches. Acceptable. Optional: drop `g.phone`/`f.primary_phone` from the search when the caller lacks `students.manage`.
- **M2 fixed:** the clerk linking a branch-1 user by PATCH gets 422, and a school-B user gets 422.
- **M2b (low, open):** `staff.py:96-104` counts an all-branches role (`branch_id IS NULL`) as "in this branch". So the clerk can still link the school **admin** login to a branch-0 staff record (201, the original probe case). This gives no extra rights, but it takes the admin's unique `staff_user_key` slot. Fix later (fss-backend): when the caller lacks `users.manage`, also reject users whose roles grant more than the caller holds, or at least reject all-branch users.
- **L2 fixed:** with capacity 2 and 1 student already enrolled, 6 parallel creates gave one 201 and five 409, and 2 rows are enrolled. A concurrency test in the suite is optional. The `FOR UPDATE` works because `fss_app` has UPDATE on `sections`.
- **Frontend `lib/students/actions.ts`:** all 13 actions call `requireApiMode()` first (API mode, not the platform host, no forwarded action). Every id goes through the anchored `UUID_RE`, and form fields go through zod. `status` is checked against an allow-list. The redirects are fixed internal paths, or `r.data.id` from the API. No string is used to build a URL.
- **Family GET form and "Use this family":** `family` is UUID-checked, and the API checks the family with `_family_visible(MANAGE)` on create, so an out-of-scope id gives 404. All links are relative `/admin/...`, so there is no open redirect. `fq` is passed as a query param. **L5 (low):** `fno` is display text from the URL (React escapes it, so no XSS). A crafted link can show "Using family FAM-1" while it attaches family X. Fix later (fss-frontend): load the `family_no` by id rather than trusting `fno`.
- **Masked values in PATCH:** `updateStudent` sends only names, gender, dob and admission_no. There is no guardian or staff edit form, so masked strings are never sent back. **UX bug:** for view-only users the tel button on the detail page dials only the digits that are not masked (`tel:223`). fss-frontend: hide the button when the phone contains `*`.
- **Menu / settings:** items are built from `/auth/me` (the module flag is already applied there), and the layout redirects to `/home` when only Home is left. A students-only user on `/admin/settings` sees the "no items" text. Every settings subpage renders `NoAccess` on a 403, and the API remains the real check. OK.
- **PII logging:** there is no `console.*` in `lib/students`, `components/students` or `(admin)`. OK.
- **Hygiene:** `.env` is git-ignored, and there are no dependency changes, so the audit was not re-run.

## PWA / Mobile
**Verdict: PASS** (fss-pwa-mobile, 2026-12-23)
- Screens: `/admin/students`, `/new`, `/[id]`, `/admin/academics`, `/admin/staff`, `/new` at 360, 390, 768, 1280 as admin (al-noor, API mode).
- Spec: `apps/web/e2e-api/10-students-mobile.spec.ts` (read-only audit; asserts no horizontal scroll). `pnpm e2e:api e2e-api/10-students-mobile.spec.ts`: 1 passed. Result: 0 overflow and 0 touch targets under 44px at all 4 widths. `SHOTS=1` saves 360px full-page shots to `docs/handoffs/screens/m2-academics-core/`.
- Fixed: `components/students/students-page.tsx` filter form was 4 stacked fields (about one screen before the first student). Now 2 columns on phone (search full width; class/section side by side; status + Search side by side); desktop unchanged. List page is 2698 -> 2562px tall.
- Looks good: student cards (initials, name, admission no, class, guardian phone, status pill), Next button, menu row scrolls sideways, academics chips and Delete are at least 44px.
- Visual roughness (not fixed, owner's call, all cosmetic):
  - `/admin/academics` is about 3500px at 360. Every section has an always-open "Add section" form and every class repeats it. Collapse into a `<details>` or an "Add section" button to cut roughly 40%.
  - Each section shows "Class teacher: X" and then the same value in the select; redundant.
  - Guardian phone truncates with an ellipsis on long names in cards (fine).
  - Seed data has only 2 classes; with many classes the academics page needs per-class collapse.
- Not checked (out of scope for the spec): keyboard types on the add form (tel/numeric) rely on Frontend's inputs; no RTL/Urdu pass yet; the `students/new` form is 2237px tall, which is acceptable but long.
- Sent back: nothing. apps/api untouched. Not committed.

## Frontend (fix after security/mobile)
**Verdict: done, 4 small fixes (apps/web only, not committed).**
- Call button hidden when the guardian phone contains `*` (`student-detail-page.tsx`).
- L5: "Use this family" now shows the family number loaded from the API (search by the `fno` hint, match by id; `fno` is never displayed). No by-id endpoint exists; if backend adds one, switch to it.
- `/admin/academics`: "Add section" is behind a `<details>`; class teacher shows as text only when there is no select. Page height 3500 -> 2854px at 360. Spec 09 updated to check the select instead of the text.
- Keyboards: tel and numeric inputs were already in place (phone `type="tel"`, roll no and CNIC `inputMode="numeric"`); no change needed.
- Ran: lint, typecheck clean; vitest 101 passed; e2e-api specs 09 + 10: 5 passed.

## Backend (fix 2)
**Verdict: M1b, family-search phone and M2b fixed (apps/api only).** `make test-api` 141 passed (before a lint-only reformat); `make lint-api` clean; students + tenant-isolation files re-run: 26 passed.
- **M1b:** `list_students` masks `guardian_phone` with `_mask_tail(..., 3)` per row when the caller lacks `students.manage` in that row's branch (`people.py`).
- **Phone search:** the guardian-phone match in the student list and the phone matches (family and guardian) in `/students/families` now apply only inside the caller's `students.manage` branches (all-branches manage counts as everywhere). The rule for families without students matches `_family_visible`.
- **M2b, option chosen: ignore all-branches roles.** `_check_user` in `staff.py` now needs a role with `branch_id = this branch` when the caller lacks `users.manage` there, so an all-branches login (e.g. admin) is rejected with 422. This is simpler than comparing role permissions.
- **Tests added** in `tests/test_students_api.py`: `test_view_only_list_masks_phone_and_phone_search_needs_manage` and `test_staff_link_rejects_all_branches_login_for_non_user_managers`.
- **Gap:** a branch-scoped manager of branch 0 who holds no manage right cannot find a family by phone even in a branch-less family they can see by name; this is intended.

## QA
**Verdict: READY FOR OWNER** (fss-qa, 2026-12-23). No blocker; one low bug (QA-1) open.

**Results** (app code unchanged by QA)
- API pytest, 4 shards on a throwaway Postgres (`pytest-shards.sh`, stands in for `make test-api`): 141 passed, 0 failed (22+28+40+51).
- `ruff check`, `ruff format --check`, `mypy`: clean. vitest 101 passed; eslint, tsc, client check clean.
- `pnpm --filter web e2e` (mock): 89 passed.
- `pnpm --filter web e2e:api` (final full run): 89 passed, 3 skipped (env-gated API-down / lockout cases), 0 failed.
- First full run: 86 passed, 1 failed (stale spec 06, below), 2 not run, 3 skipped.

**Test changes** (`apps/web/e2e-api`)
- `11-students-owner-flow-api`: rewritten against the real screens (old steps could skip silently or pass vacuously). Adds same student name in both schools, double-tap submit, Urdu/long names, wrong phone, lost session, module off/on, teacher masking and phone search.
- `06`: an accountant typing `/admin/settings` is no longer redirected (they now have an admin area). Asserts an empty settings page and "No access" on five subpages. Intended change (Frontend/Security sections); lead may overrule.
- `auth-api`: password change, reset and lockout now use throwaway users, so the suite can be re-run without a DB reset.
- Dev DB: `al-noor/teacher` and `city-grammar/accountant` passwords had been left changed by an earlier run; restored to the seed password through the API. `teacher` no longer forces a change on first login in this DB.

**Bugs**
- **QA-1 (low, fss-frontend):** add a student whose last name is 100 characters with no space, open the detail page at 360px. Expected: text wraps. Actual: the page scrolls sideways. Names with spaces and Urdu names are fine. Kept as `test.fail` in spec 11; remove that line with the fix.

**Open / not covered**
- Security has not re-reviewed "Backend (fix 2)" (M1b, M2b) or the later `search_families` query rewrite in `people.py`; its last verdict predates both. Tests pass, but do that review before the pilot.
- Also open from earlier: teacher sees all sections (not only own), L1, L3, L4; parent logins are out of scope, so "parent with kids in two schools" was not tested.
- Leftover `apps/web/pw.manual.tmp.config.ts` (temporary config, unused): leave it out of the commit.
- The dev DB now holds QA test students, staff and users. Use a freshly seeded DB for a clean demo.

**How to try it (owner)**
1. Docker stack chalta ho. `apps/web` mein `pnpm build`, phir `API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 FSS_ENV=local pnpm start -p 3200`.
2. `http://localhost:3200/login?school=al-noor` kholein; login `admin` / `fss-dev-pass-2026` (sirf dev ka test account).
3. **Students**: search aur Class/Section filter lagayein; "Add student" se bachcha aur guardian add karein; us ke page se "Add a brother or sister", naam edit, class badlein, "Mark as inactive" (do dafa tap).
4. **Classes and subjects**: section add karein aur class teacher chunein. **Staff**: naya staff member add karein.
5. `?school=city-grammar` se login karke dekhein: al-noor ke students wahan nazar nahi aate. Phone size (360px) window mein bhi dekhein.

## Security re-check 2
**Verdict: PASS** (fss-security, 2026-12-23; no critical/high/medium). M1b and M2b are fixed. The `search_families` rewrite is right for every family that has students; one low gap (L6) for families without students.
- **Scope:** only the "Backend (fix 2)" changes and the lead's `search_families` rewrite.
- **Ran:** `pytest tests/test_students_api.py tests/test_tenant_isolation.py` 26 passed. Plus a probe outside the repo: admin, teacher (all branches / branch 0), manager of branch 0, view-everywhere + manage-branch-0, school B, `staff.manage`-only clerk.
- **M1b fixed:** teachers get `****-****001` in every list row and 0 hits on a phone search. The mixed user sees branch 0 in clear and branch 1 masked, and phone search matches branch 0 only.
- **`search_families`:** static SQL, all values bound, no `noqa`. NULL scope (all branches) matches everywhere. An empty array matches no family that has students.
- **Tenant isolation:** neither school finds the other's phones or families; school B opening a school-A guardian id gets 404.
- **L6 (low, open) Families without students are open to view-only users.** `people.py` `pm.ok` and `_family_visible` return true for a family with no students, even when the caller holds `students.manage` nowhere.
  - Probe (family inserted by SQL): a teacher finds it by phone and gets the full phone and CNIC from `/students/families` and `/students/guardians/{id}`. So the "Gap" line in "Backend (fix 2)" is wrong: the family is found, unmasked.
  - Low because I found no API path that leaves such a family: create inserts family and student in one request, and there is no student delete. It becomes medium once an import, a student delete or a family move exists.
  - Fix (fss-backend, before any of those): the no-students case must also need a non-empty scope. SQL: `cardinality(CAST(:mscope AS uuid[])) > 0 AND NOT EXISTS (...)`, same in `_family_visible`; add a test.
- **M2b fixed:** for the clerk, both create and PATCH reject (422) the all-branches admin, a branch-1 user, a school-B user and a random id. A branch-0 user is accepted.
- **L7 (low, open; from reading the code, not probed):** `staff.py` PATCH with only `branch_id` skips `_check_user`, so an already linked login is not re-checked against the new branch. Gives no extra rights. Fix later (fss-backend): check `changes.get("user_id", current.user_id)` when the branch changes.

## Frontend (fix QA-1)
- Fixed: `student-detail-page.tsx` root has `[overflow-wrap:anywhere]` (covers heading and sibling links; student card and guardian names already truncate); sibling admission no. is `shrink-0`.
- Removed the `test.fail` line (and "open bug" from the title) in `e2e-api/11`. No shared component or mock screen changed.
- eslint and tsc clean; `e2e:api` specs 10 + 11: 10 passed, 0 failed. A long sibling name has no test of its own.
