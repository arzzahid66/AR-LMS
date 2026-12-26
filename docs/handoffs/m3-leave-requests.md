# Handoff: M3 leave requests for students

- **Milestone:** M3 (attendance)
- **Branch:** feature/m3-leave-requests (on feature/m3-attendance-alerts), worktree `.claude/worktrees/m5-parent`
- **Feature flag:** new `leave_requests` (starts off for all schools); also needs `parent_portal` and module `attendance`
- **Goal (one line):** a parent asks for leave on the phone, the school approves or rejects it, and the attendance sheet already shows the child as On Leave on those days.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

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
