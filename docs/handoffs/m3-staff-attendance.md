# Handoff: M3 staff attendance (manual)

- **Milestone:** M3 (deferred items)
- **Branch:** feature/m3-staff-attendance (worktree), merged by the lead into feature/m2-import
- **Feature flag:** module `attendance`
- **Goal (one line):** the office marks the staff's day in a minute, and the principal sees who is late or absent and a monthly report.
- **Status:** backend ☑ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-25)
1. **Daily sheet** per branch and date (school timezone): active staff, "all present", then change the exceptions: P/A/L/LV/HD, optional check-in and check-out times, optional note. One record per staff member per day. No future dates; joined-on respected; a member who left stays in old reports.
2. **Late minutes** are computed from check-in and the member's shift start (`shift_start`, `shift_end` on `staff`, optional). No shift means no late minutes, never a guess. Status is what the office chose; the system only suggests "late". Worked minutes when both times are there. The record keeps the shift it was computed with, so a later shift change does not rewrite history.
3. **Past days:** same rule as student attendance (who may correct, reason needed, audited). Reuse that code's rules; two people saving the same sheet must not silently overwrite each other.
4. **Monthly report** per branch: per person days present, absent, late, leave, half day, unmarked, total late minutes; a person's own month in detail; CSV download with the same safety rules as the fee reports.
5. **Permission:** teachers hold `attendance.manage` for their students and must not mark or read staff attendance. Propose the narrowest existing permission (likely `staff.view` / `staff.manage`) and say why. Branch-scoped. Someone with the right may mark their own row, and the report shows who marked it.
6. Table `staff_attendance` per DB-ARCHITECTURE 6.4 and the AGENTS.md tenant-table rules, in the leak test. `source` is `manual` only for now.

**Out of scope:** QR/biometric/self check-in, leave applications, holidays, salary deductions, notifications, sandwich days.

**Screens (frontend step):** Attendance → Staff: daily sheet (phone first), monthly report, one person's month; shift times on the staff form.

## Backend
**Verdict: ready for security and frontend.** Module `attendance` (no new flag or permission key).

**Changed**
- New `modules/attendance/staff.py`, migration `0018_staff_attendance.py` (down_revision 0016; table `staff_attendance`, `staff.shift_start/shift_end`), `tests/test_staff_attendance.py`.
- `students/staff.py`: shift times on create/update/read. CSV safety moved to `core/csvfile.py` (fees reports use it). `core/tenancy.set_audit_reason`, `core/schemas.LocalTime`. Leak test, conftest cleanup, DB-ARCHITECTURE 6.4, openapi.json, TS client.

**Endpoints** (`/api/v1/attendance/staff`; other branch = 404)
- `GET /sheet?branch_id&date` (staff.view) · `PUT /sheet` (staff.manage)
- `GET /report?branch_id&month` · `GET /report.csv` · `GET /members/{staff_id}?month` (staff.view)

**Permission:** `staff.view` / `staff.manage`: admin and principal hold them, teachers and parents do not. A past day also needs `academics.manage` in the branch (same "office" rule as students), a reason, and the current session.

**Frontend**
- PUT body `{branch_id, date, reason?, records:[{staff_id,status,check_in?,check_out?,note?,version?}]}`. Send each row's `version` back; 409 = nothing saved, reload. Any subset may be sent; unchanged rows are skipped.
- Show `editable` / `reason_required`. "All present" is client side. Suggest "late" from `shift_start`. A/LV must have no times. Times are school wall clock `HH:MM`.
- Staff form: optional `shift_start` / `shift_end` (422 if end <= start; send null to clear).
- Screens show only when `/me` lists `staff.*`, which it does only while module `students` is on (also where staff records are made).

**Security, please look at:** branch rules in `_rows` / `_report` / `get_staff_month`; the `version` upsert; the past-day rule; `staff.manage` may mark its own row (`self_marked`, marker name shown); name and employee number cells in the CSV.

**Rules chosen (assumptions)**
- Late minutes only for P and L with check-in and shift start; none for HD. No overnight shifts (check-out before check-in is refused).
- The record keeps branch and shift from its first save. A past day first entered now uses the current shift.
- Unmarked = days the branch sheet was used and the person has no record (no holiday calendar). No leaving date exists, so for someone inactive or moved it stops at their last record.
- A person who left is on a past sheet only for days they were already marked.

**Test:** `make test-api`. Sharded full run: 244 passed, 1 failed, 2 skipped; the failure was the `set_config` guard test, fixed, then `test_guards` + `test_staff_attendance` 24 passed (full suite not repeated). ruff, format, mypy clean after the fix. No new seed data: add staff, enable `attendance` and `students`.

**Known gaps:** no person-level CSV; the audit reason is stored in `audit_log` only, not returned; `docs/erd/index.html` and the claude.ai ERD not updated.
