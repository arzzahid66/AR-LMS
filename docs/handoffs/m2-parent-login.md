# Handoff: M2 parent logins

- **Milestone:** M2 (parent accounts)
- **Branch:** feature/m2-parent-login (on feature/m2-import)
- **Feature flag:** `parent_portal` (new, off for every school; dev seed switches it on for the demo schools)
- **Goal (one line):** the office gives a guardian a login, and the parent signs in on the phone and sees their own children, and only them.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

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
