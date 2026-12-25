# Handoff: M2 parent logins for a whole class

- **Milestone:** M2 (parent accounts)
- **Branch:** feature/m2-class-parent-logins (on feature/m2-parent-login), in the worktree `.claude/worktrees/m4-reports`
- **Feature flag:** `parent_portal` (existing, off)
- **Goal (one line):** the office picks a class section, makes logins for all its parents in one go and prints the slips.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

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
