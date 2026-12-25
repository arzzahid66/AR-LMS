# Handoff: owner decisions of 2026-12-25 (RULES R11)

- **Milestone:** M2-M4 follow-ups
- **Branch:** feature/m2-owner-decisions (worktree `.claude/worktrees/m4-reports`, on feature/m2-import)
- **Goal (one line):** the three small changes the owner accepted.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-25)
1. **Students cap (R11.1): warn, never block.** Count the active students of the school against the plan limit in force (per-school override first). School: when at or above the cap, office users with `students.manage` see a notice on the students list, admission form and import check ("Your plan covers N students, you have M. You can keep adding; please contact us."). The import check also warns when the file would pass it. Super Admin school list/detail: count, cap, "over the cap".
2. **Discount reasons (R11.2):** API returns the reason (and rejection note, if the same field family) only to `fees.waive` or `fees.approve` in that branch, else null; the screens leave it out. Check every place: student fee page, discounts list, challan detail/lines, PDFs, reports, CSVs.
3. **Staff report (R11.6):** filter "only absent or late" on `/admin/attendance/staff/report`, kept in the CSV download; a table from `md` up, cards on phones.
No migration expected; if one is needed, stop and tell the lead (another branch adds one now).
