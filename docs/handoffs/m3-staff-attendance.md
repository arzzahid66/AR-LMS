# Handoff: M3 staff attendance (manual)

- **Milestone:** M3 (deferred items)
- **Branch:** feature/m3-staff-attendance (worktree), merged by the lead into feature/m2-import
- **Feature flag:** module `attendance`
- **Goal (one line):** the office marks the staff's day in a minute, and the principal sees who is late or absent and a monthly report.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-25)
1. **Daily sheet** per branch and date (school timezone): active staff, "all present", then change the exceptions: P/A/L/LV/HD, optional check-in and check-out times, optional note. One record per staff member per day. No future dates; joined-on respected; a member who left stays in old reports.
2. **Late minutes** are computed from check-in and the member's shift start (`shift_start`, `shift_end` on `staff`, optional). No shift means no late minutes, never a guess. Status is what the office chose; the system only suggests "late". Worked minutes when both times are there. The record keeps the shift it was computed with, so a later shift change does not rewrite history.
3. **Past days:** same rule as student attendance (who may correct, reason needed, audited). Reuse that code's rules; two people saving the same sheet must not silently overwrite each other.
4. **Monthly report** per branch: per person days present, absent, late, leave, half day, unmarked, total late minutes; a person's own month in detail; CSV download with the same safety rules as the fee reports.
5. **Permission:** teachers hold `attendance.manage` for their students and must not mark or read staff attendance. Propose the narrowest existing permission (likely `staff.view` / `staff.manage`) and say why. Branch-scoped. Someone with the right may mark their own row, and the report shows who marked it.
6. Table `staff_attendance` per DB-ARCHITECTURE 6.4 and the AGENTS.md tenant-table rules, in the leak test. `source` is `manual` only for now.

**Out of scope:** QR/biometric/self check-in, leave applications, holidays, salary deductions, notifications, sandwich days.

**Screens (frontend step):** Attendance → Staff: daily sheet (phone first), monthly report, one person's month; shift times on the staff form.
