# Handoff: owner decisions of 2026-12-25 (RULES R11)

- **Milestone:** M2-M4 follow-ups
- **Branch:** feature/m2-owner-decisions (worktree `.claude/worktrees/m4-reports`, on feature/m2-import)
- **Goal (one line):** the three small changes the owner accepted.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☑ · qa ☐ · owner ☐

## Scope (lead, 2026-12-25)
1. **Students cap (R11.1): warn, never block.** Count the active students of the school against the plan limit in force (per-school override first). School: when at or above the cap, office users with `students.manage` see a notice on the students list, admission form and import check ("Your plan covers N students, you have M. You can keep adding; please contact us."). The import check also warns when the file would pass it. Super Admin school list/detail: count, cap, "over the cap".
2. **Discount reasons (R11.2):** API returns the reason (and rejection note, if the same field family) only to `fees.waive` or `fees.approve` in that branch, else null; the screens leave it out. Check every place: student fee page, discounts list, challan detail/lines, PDFs, reports, CSVs.
3. **Staff report (R11.6):** filter "only absent or late" on `/admin/attendance/staff/report`, kept in the CSV download; a table from `md` up, cards on phones.
No migration expected; if one is needed, stop and tell the lead (another branch adds one now).

## Backend
Verdict: all three items done (Super Admin part added with migration approved by the lead).
- `GET /api/v1/students/plan-usage` (new, `students.manage` in any branch): `{cap: int|null, active_students, reached}` (school-wide; reached = at or above cap).
- Import report (upload/get/decisions): `plan` = `{cap, active_students, reached, after_import, will_exceed}`; null once no longer open. Nothing is ever refused.
- Platform school list and detail: `students_count`, `students_cap: int|null`, `over_cap` (count > cap, not "at"). One statement for the list.
- Cap = `tenant_modules.limits.students_cap` of module `students`; count = `status = 'active'`.
- Migration `0019_platform_student_counts` (relink if another 0019 lands): column grant `SELECT (tenant_id, status)` on `students` to `fss_platform`. Same pattern as 0015; the role already bypasses RLS. A SECURITY DEFINER function would be owned by `fss_owner`, which forced RLS blinds. The role can see school + status per row, no id or personal data.
- Fixed: platform `PUT .../modules/{key}` without `limits` used to wipe them; now it keeps them (`{}` still removes). The web toggle already resent them, so only direct API calls were affected.
- `Discount.reason`, `decision_reason`, `end_reason` are null without `fees.waive`/`fees.approve` in the student's branch. Challans, PDF, reports, CSVs never held a discount reason.
- Staff report and `.csv`: `only_absent_late=true` keeps people with at least one A or L in the month (days/totals complete; P with late minutes does not count).
- No new permission or feature flag. Security: the grant, the new endpoint, `_hide_reasons` in `fees/discounts.py`.
- Tests: `tests/test_owner_decisions.py`, two new ones at the end of `tests/test_platform.py`.

## Frontend
**Verdict: done, ready for pwa-mobile and security.** No new route, flag or permission.
- Cap notice (`students/plan-notice.tsx`): students list and admission form for `students.manage` (form: only when reached); import check also warns "after this import". A failed `plan-usage` call shows nothing.
- Discount card: a null reason / decision / end reason is left out (`fee-desk/discount-card.tsx`, the only place that showed them).
- Staff report: "Only absent or late" (`only_absent_late=true` in the URL), kept by month change, CSV, person page and back; table from `md` (no day grid there: it is on the person's page), cards below.
- Super Admin school list and detail: "N of CAP" + "Over the cap" (`platform/students-count.tsx`).
- Also edited: `lib/students/{import,plan,plan-usage}.ts`, `import-check.tsx`, `new-student-page.tsx`, `students-page.tsx`, staff report pages and CSV route, `messages/en.ts`.

**Tests:** eslint, tsc clean; vitest 188 passed. Own stack (db `fss-fe31-db` :5547, API 8020, platform 8021, web 3230):
- `31-owner-decisions-api` 4 passed.
- `02`, `03`, `09`, `18`, `26`, `27` together: 35 passed, 1 failed, 4 not run, 1 skipped (API-down case). The failure was spec 18 hitting its 30 s test limit on a click; `18` alone then: 7 passed.

**For mobile (360px):** notice on list/form/import check; report filter row; console school cards. **Open:** `/login?school=city-grammar` (`admin`, password in `seed_dev.py`); set a cap in the console, `fees` is off for this school by default.

## Security
**Verdict: PASS** (0 critical, 0 high, 0 medium, 1 low). API and web diff as in the working tree.

- **O1 (low, fss-backend, from reading) Switching a module without `limits` can undo a limit change made at the same moment.** `apps/api/app/platform/plans.py:251-256` reads the limits, then writes them back without a lock; the web toggle does the same (`apps/web/lib/platform/actions.ts:193`). Two super admins at once could restore an old cap. It only affects a warning, and the audit entry shows the values. Fix when convenient: keep the stored `limits` inside the upsert, and let the web leave `limits` out.

**Checked and held (reproduced unless marked)**
- **Grant 0019:** `fss_platform` can count students and read `tenant_id` and `status`, nothing else: name, id, `*`, whole row, filter on admission no, `ctid`, COPY, FOR UPDATE and UPDATE all refused. One row per student is readable, but nothing tells who it is. The API returns counts only.
- **Plan usage:** needs `students.manage`; view-only 403, module off 403, another school never counted, odd cap values (list, object, text, negative) mean no limit. School-wide numbers for a one-branch manager are **acceptable**: R11.1 is about the school's plan, and it is one total with no names or branch split. That person can work out the size of the other branches together; the lead may mention it to the owner.
- **Discount reasons:** null without waive/approve in the student's branch, also with that right only elsewhere. After a branch change the old branch's waiver sees nothing and the new branch's sees the reason. 403, 409 and 422 texts never held a stored reason. 31 fee and student GETs as a view/manage user: no reason in any body.
- **PDF and audit (reading):** the PDF routes answered 503 here (no WeasyPrint libraries), but the PDF code never reads a discount reason; the only reason printed is a challan's void reason. No school endpoint reads `audit_log`, which still stores the reasons: any future audit screen must apply R11.2.
- **`only_absent_late`:** other branch and other school 404 on report and CSV; the filter runs after the branch check. The web CSV route passes only `true`.
- **`PUT .../modules/{key}`:** left out keeps limits, `{}` removes them, the audit entry shows what was stored.
- **Cap never blocks:** admission and import above the cap succeed, cap 0 included; the web notice failing hides only the notice.

**Test:** 3 probes passed; `test_owner_decisions`, `test_fees_discounts`, `test_platform`, `test_guards`, `test_openapi` 55 passed, 0 failed; 0019 down and up clean. Full suite and browser not run.

## PWA / Mobile
**Verdict: PASS**
- Checked at 360, 768, 1280 (long English school, Urdu school, long/Urdu/unbroken staff names): cap notice (list, admission, import), report filter, cards/table, empty state, discount card (no reason), console list/detail. Sideways scroll 0, targets under 44px 0, notice 14px and fully visible.
- Fixed: report table scrolled 368px at 768 (now P/A/L/LV/HD headers until `lg`, names wrap); console phone card cut long school names; "Over the cap" no longer breaks in two.
- Runs: vitest 188/188, eslint 0, tsc 0. Spec 31 4/4, 26 8/8, 03 1/1, 02 15 passed 1 skipped (with `--timeout 90000`).
- Failures on the way, machine at 100% CPU: first run of 31/26/02/03 had 3 failed (slow sign-in / school create), 17 not run; second had 1 failed (02 login, 30 s limit), 13 not run.
- Minor, not changed: the school header cuts a very long name with "...".
- Screens: `docs/handoffs/screens/m2-owner-decisions/`. Own stack (db :5591, API 8040/8041, web 3240) removed.

## QA
**Verdict: READY FOR OWNER** (2026-12-25, working tree with the lead's O1 fix). No product bug found.
Own stack with a fresh DB (db 5596, APIs 8050/8051, web 3250), one Playwright worker (e2e-api) / two (mock). Dev stack not touched.

**Results** (0 failed in every run below)
- Spec 31 + new spec 32 (7 tests): 11 passed, twice.
- Cap none / not reached / exactly reached / passed / zero: notice and console flag right ("over" only above the cap); admission works at cap 0; an import landing on the cap does not warn, one over does, both import.
- Console: students module off then on keeps the cap; the school API follows the switch.
- O1: 25 rounds of a switch without `limits` beside a limit change, the change always survives. The same test fails in round 2 on the old read-then-write code (tried on my container copy only).
- Discount reason: view-only and waive/approve in another branch only see none; waive or approve in the student's branch, or school-wide approve, see it.
- Staff report: L and A kept, P and LV filtered out, CSV follows the filter; long, unbroken and Urdu names fit at 360, 768 and 1280.
- Two schools at once: own cap, count and staff only.
- Regression: 02, 03, 09, 18, 26, 27: 40 passed, 1 skipped (API-down, then run alone: 1 passed). 18 three times: 21 passed. 02 three times: 45 passed, 3 skipped. Mock e2e 89, vitest 188, tsc and eslint clean.
- Full API pytest: run by the lead, not by me.

**The two earlier timeouts**
- Spec 02 "slow login": a fault in the spec, not the app. The test waits up to 30.5 s for a fresh one-time code inside a 30 s limit (26 s seen here). Fixed: that test now has 90 s.
- Spec 18 click timeout: not reproduced (4 runs, about 50% CPU; longest test 15 s of 30 s). Seen at 100% CPU only, so CPU load is the likely cause, not proven.

**Not tested:** a real phone or installed PWA, PDFs in a running API (Security read the code; no discount reason there), PgBouncer (Security's tests did not use it either).
**For the lead:** a one-branch manager sees the school-wide student count (Security accepted it; the owner may want to know).
**My changes:** `apps/web/e2e-api/32-owner-decisions-edges-api.spec.ts` (new), `02-platform-ui.spec.ts` (time limit), this section.

**How to try:** Super Admin console mein school kholein, plan/limit mein students cap set karein (mojooda students se kam). School admin se Students kholein: notice dikhega, phir bhi add ho jata hai. Attendance -> Staff -> Report mein "Only absent or late" tick karein. Fee viewer user (bina waive/approve) ko student ki fee screen par discount ki wajah nahin dikhni chahiye. Login `city-grammar` / `admin`, password `apps/api/scripts/seed_dev.py`.
