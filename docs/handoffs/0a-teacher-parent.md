# Handoff: Phase 0A slice 4: teacher mark attendance (phone) + parent home

- **Milestone:** Phase 0A (clickable prototype, mock data)
- **Branch:** feature/phase-0a-prototype
- **Feature flag:** module keys `attendance`, `fees`, `announcements` (mock `tenant_modules`; hide what is off)
- **Goal (one line):** On a phone, a teacher marks today's class attendance in a few taps and a parent sees each child's attendance and dues, both in the school's own branding, on mock data.
- **Scope (mock data only; read `docs/ATTENDANCE.md` and `docs/PARENT-PORTAL.md`; reuse the per-school data and `lib/fees.ts` from slice 3):**
  - **Teacher** (`/teacher`, `/teacher/attendance`): teacher has 1–2 assigned class/sections (mock). Attendance screen for today: everyone starts **Present**; tap a student to cycle/mark Absent or Late (and optional Leave if the doc says so); live counts (present/absent/late); sticky bottom **Save** bar. Before save, any student without a status must be confirmed (RULES R7.4: never silently auto-absent; with the "all Present" default, show a confirm summary before saving). After save: success state with an **Undo** (default 5 min window, RULES R7.3) and a note that parents get notified after the undo window (mock text only, no real push). Re-opening the same class/day shows saved marks and allows a correction (shows "parents will get an update"). One record per student per day.
  - **Teacher home** `/teacher`: today's classes with status (marked / not marked).
  - **Parent** (`/parent`, `/parent/attendance`, `/parent/fees`): parent mock account with 2 children in **this school** (from the slice-3 family data). **Child switcher** at top. Home: today's attendance for the selected child (present / absent / late / not marked yet), dues summary (balance from allocations, due date, overdue badge), latest announcements if the module is on. Attendance page: month calendar with present/absent/late days. Fees page: challans list with balance and paid receipts (read-only; no pay button yet — online payment is Phase 2).
  - Attendance saved by the teacher in this prototype should show on the parent side only if trivially possible within the same client store; otherwise use separate mock data and note it.
  - Loading, empty (e.g. no class assigned, no challans) and error states. All strings via i18n. Phone first: 360px, thumb-reachable actions, 44px targets.
- **Out of scope:** real notifications/Web Push, offline queue/service worker, QR/face/biometric, period-wise attendance, leave applications, office manual attendance screen, online fee payment, real API.
- **Status:** backend n/a · frontend ☑ · pwa-mobile ☑ · security n/a (Phase 0A) · qa ☑ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

## Backend
Skipped in Phase 0A (AGENTS.md).

## Frontend
_2026-12-22, fss-frontend_

**What was built** (all in `apps/web`, on the slice-3 per-school data, store and `lib/fees.ts`):
- Mock data (`mocks/school-data.ts`, types in `mocks/school-types.ts`): `attendance` records (one per student per school day, Mon–Fri, 2 Nov–21 Dec; ~5% absent, ~6% late, ~2% on leave), today's marks only for the class the mock teacher already marked, `announcements`, and a mock `session` (teacher name + assigned sections; parent family). Al-Noor teacher "Saima Rafiq": **Class 1 A** (not marked today) and **Class 4 A** (marked 08:10). City Grammar teacher "Nadia Hassan": **Nursery A**. Parent = family F-001 in each school (Al-Noor: Ayesha + Hafsa Khan; City Grammar: Ayesha + Rabia Khan).
- Attendance rules `lib/attendance.ts` (pure): `startDraft` (saved marks → correction mode, else everyone Present and "not checked"), `mark`, `untouched`, `counts`, `saveAttendance` (throws if unchecked students are not confirmed; replaces the record for the same student and day; queues one alert per student with `send_after = save + 5 min`; a correction only touches changed students and queues "update" alerts; leave gets no alert), `undoMsLeft` / `undoSave` (inside the window only: puts back the earlier records and cancels the alerts), `notificationState` (queued / sent / cancelled), `presentPercent` (late counts as present, leave left out).
- What each login gets (`lib/views.ts`, applied on the server in the layouts): the teacher's browser receives only the assigned sections' students and their attendance (no fees); the parent's browser receives only their own children (attendance, challans, allocations, payments, own family). The admin keeps the full school data.
- Teacher:
  - `/teacher`: "Hello, <name>", today's date, one card per assigned class with **Marked / Not marked** (status tokens). Empty state: "No class assigned yet".
  - `/teacher/attendance?section=<id>` (default: first class): class chips when there are 2 classes, live counts (Present / Absent / Late), a "Confirm the other N as Present" button, one row per student with **P / A / L** buttons (44x44, `aria-pressed`, label "Absent: <name>"); unchecked rows say "Not checked yet". Sticky bottom bar with **Save attendance (N)**. If some students were not checked, the bar turns into a confirm: "N students were not checked. They will be saved as Present." + their names → **Check again** / **Yes, save** (R7.4).
  - After save: green panel "Attendance saved. Parents are notified after 5 minutes…" with **Undo (m:ss left)** that counts down; after the window: "Parents have been notified." Undo → "Undone. Nothing was sent to parents." and the sheet goes back to the earlier state.
  - Re-opening a saved class (e.g. Class 4 A): "Already saved today. If you change a mark, the parent gets an update."; the bar shows "No changes to save" (disabled) until a mark changes, then **Save changes (N)** → "Changes saved. Parents of N students will get an update." + Undo.
  - Teacher home and the attendance screen share the same client store, so a save shows as "Marked" on `/teacher` right away.
- Parent:
  - Child switcher (chips with name + class, `aria-pressed`) at the top of each parent page; the choice is kept across Home / Attendance / Fees.
  - `/parent`: child name, **Today** card (badge + "Marked at …", or "Not marked yet today."), **Fees due** card ("To pay" = latest challan + carried older balance, due date, Overdue badge, "All paid"), latest 3 **announcements** (only when the module is on: City Grammar). Each card only when its module is on.
  - `/parent/attendance`: month calendar (Mon-first grid, letter + status colour per day, today ringed, weekends/no data plain), previous/next month, "Present this month: N%", counts per status with legend.
  - `/parent/fees`: read-only challan cards (month, status, challan no., due date, total / paid / balance), "Still due from before: …" for carried arrears, receipts (receipt no., method, time, reversal marked). No pay button; note "Pay at the school office or bank. Online payment comes later."
- Amounts on parent screens are `dir="ltr"` so "-Rs 1,500" stays right in RTL. All colours are theme tokens (`success / warning / danger / muted`, primary).
- States: loading = existing area `loading.tsx`; new `teacher/error.tsx` and `parent/error.tsx` keep the school shell; empty states: no class assigned, no students in class, no child linked, no challans, no attendance this month, no announcements.
- Guards: `/teacher/attendance` and `/parent/attendance` need `attendance`, `/parent/fees` needs `fees` (`requireSection`); City Grammar parent `/parent/fees` → "Page not found".
- `components/area-home.tsx` is no longer used by any page (I could not delete it: `rm` is blocked here). It and the `home.welcome` / `home.body` strings can be removed in a later cleanup.

**Routes and roles**
| URL | Role | Module |
|---|---|---|
| `/teacher` | teacher | (cards link only when attendance is on) |
| `/teacher/attendance`, `?section=<id>` | teacher | `attendance` |
| `/parent` | parent | cards per module (`attendance`, `fees`, `announcements`) |
| `/parent/attendance` | parent | `attendance` |
| `/parent/fees` | parent | `fees` |

**How to open locally**
- `pnpm build`, `pnpm start` → http://localhost:3000/login?school=al-noor → **Teacher** or **Parent** (no passwords). City Grammar: http://localhost:3000/login?school=city-grammar.
- Try (teacher): Class 1 A → tap A for Ali Ahmed → Save attendance (5) → confirm → Undo → save again → Home shows Marked. Class 4 A → change Hafsa Khan → Save changes (1).
- Try (parent): switch Ayesha / Hafsa; Hafsa has November arrears and is marked today; Attendance → previous month; Fees → receipts on Ayesha.

**Checks (2026-12-22, repo root)**
- `pnpm lint`: pass. `pnpm typecheck`: pass.
- `pnpm test`: 8 files, **43/43** pass. New `lib/attendance.test.ts` (12): default Present + not checked, save refused without confirm, save without confirm once all checked; one record per student per day (re-save updates, another day is separate); undo window (alerts queued until +5 min then sent; undo at 4:59 restores and cancels; undo at 5:00 refused; no double undo); correction (only the changed student, "update" alert, undo of a correction restores "absent"); `presentPercent`. `mocks/school-data.test.ts` +2: parent view only the family's children; teacher view only assigned sections and no fees.
- `pnpm build`: pass. `pnpm e2e`: **79/79** pass (new `e2e/teacher-parent.spec.ts`, 5 tests: teacher home, mark + confirm + save + undo + home shows Marked, correction, parent switcher/today/dues/calendar/fees, City Grammar parent announcements + fees off). Port 3100 free afterwards. (The last lint fix was in a test file only, after the e2e run.)
- Own check on the production build (`next start -p 3101`, stopped by PID) at 360 and 1280: teacher home, attendance (start, confirm, saved), parent home, attendance, fees: no horizontal scroll, no target under 44px (the month arrows were 38px wide; fixed with `min-w-11`).

**Assumptions**
- Teacher marks only P / A / L. "On leave" comes from approved leave applications (out of scope) and shows on the parent calendar from mock history only.
- Saving needs every student checked or confirmed; the "Confirm the other N as Present" button counts as that confirm.
- Undo is per save and only inside 5 minutes (real clock). Corrections are allowed all day with no time limit (the edit window setting is for later).
- A correction alert goes only to students whose mark changed. Leave never sends an alert.
- Notifications are mock rows only (no push). Late arrivals have no real time; the mock uses 08:40 for late and 08:05 for present.
- **Teacher → parent link:** not shown live. The teacher and parent are separate logins; the store resets on sign-out (no shared storage in the prototype), so the parent side shows the mock data (Hafsa marked at 08:10 in Class 4 A, Ayesha not marked yet in Class 1 A), which matches what the teacher sees at the start.
- Calendar weekday names are i18n keys; school days are Mon–Fri in the mock (no holiday calendar yet).
- Parent "To pay" uses the latest challan's amount to pay now (it already includes older unpaid challans), so nothing is counted twice.

**What fss-pwa-mobile should check**
- 360x800 `/teacher/attendance`: the sticky Save bar (with the safe-area padding) over the list while scrolling, its confirm state (names list can be long), the P/A/L buttons per row with long names, the Undo countdown panel; thumb reach of Save and Undo.
- 360 `/parent` and the child switcher chips (long names, 2–3 children), the dues amount size, `/parent/attendance` calendar cells (7 columns at 360, letters readable, today ring), `/parent/fees` cards with the 3-column total / paid / balance.
- RTL: calendar order and the ‹ › arrows (`rtl:rotate-180`), amounts stay LTR.
- Contrast of the P/A/L selected states and the faded "not checked" Present (opacity 60%).

### Fix 2026-12-22 (send back from qa)
Bug 1 (fee tariff in the teacher's page data) is fixed. Both views are now allow-lists.
- `lib/views.ts`: `teacherView` and `parentView` build their result field by field (no `...data`). The return type is the new `SchoolView` (`mocks/school-types.ts`): every `SchoolData` field is required unless it is listed in `OmittableKey`, so a new field fails typecheck until someone decides who may see it.
  - Teacher gets only: `today`, the assigned sections and their classes, the assigned students, their attendance and alerts, and `session` (name + section ids; the parent family id is blanked). No `fee_heads`, `fee_structures`, challans, items, payments, allocations, families, guardians, announcements or the school-wide `attendance_today`. These keys are **left out entirely**, not sent as empty lists.
  - Parent gets only: `today`, their children's sections and classes, their children, their own family and its guardians, their children's challans / items / allocations / payments, attendance and alerts, announcements, and `session` (family id only; the teacher name is blanked). No `fee_heads`, `fee_structures` or `attendance_today`.
- `components/admin/school-store.tsx`: takes a `SchoolView` and fills any left-out field with an empty value in the browser, so the screens are unchanged.
- `mocks/school-data.test.ts`: the teacher view has none of those keys; the parent view has only its own family, only its children's sections and classes, and no `fee_heads` / `fee_structures` / `attendance_today`.
- `eslint.config.mjs`: also ignores `playwright-report/**` and `test-results/**`. QA's failing run left trace-viewer bundles there, and `pnpm lint` linted them (hundreds of warnings, then a failure). They are generated and gitignored.
- I did not touch pwa-mobile's edits (`mark-attendance.tsx`, `parent-attendance.tsx`).
- Checks: `pnpm lint` pass, `pnpm typecheck` pass, `pnpm test` 8 files **43/43**, `pnpm build` pass, `pnpm e2e` **89/89** (incl. QA's "teacher sees only assigned sections and no fee or family data" in both projects). Port 3100 free afterwards.

## PWA / Mobile
_2026-12-22, fss-pwa-mobile_

**How checked:** `pnpm build` + `next start -p 3100` (stopped by PID), Playwright Chromium at 360x800, 390x844, 1280x800, both schools. DOM checks for overflow, targets under 44px, positions of the sticky bar / last row / Undo. The mock classes have 5 students, so for scroll tests I cloned rows in the DOM (display only) to make a 30-row class and set one name to "Muhammad Abdul Rehman Chaudhry Siddiqui".

| Screen | School / size | Result |
|---|---|---|
| Teacher home | Al-Noor 360 | Greeting, date, 2 class cards with Marked / Not marked |
| Mark attendance, Class 1 A | Al-Noor 360 | Class chips 44px; counts; "Confirm the other N as Present"; rows: long name truncates, P/A/L stay 44x44. Real flow: tap A for one student → Confirm others → Save = 3 taps (well under 30 s for a class of 30) |
| Sticky Save bar, 30 rows | 360 | Stays at the bottom while scrolling (731–800); at the end of the list the last row ends above the bar (662 vs 675), so nothing is covered. Safe-area padding `max(0.75rem, env(safe-area-inset-bottom))` present |
| Confirm state | 360 | "5 students were not checked…" + names + Check again / Yes, save: bar 157px. With ~29 names it would be ~270px, still leaving most of the list visible |
| Saved + Undo | 360 | See fix 1 |
| Correction, Class 4 A | Al-Noor 360 | "Already saved today…" note; bar "No changes to save" (disabled) → after one change "Save changes (1)" |
| Single class | City Grammar 390 | No chips (one class), flow OK |
| Parent home | Al-Noor 360, City Grammar 390 | Child chips 46px tall; Today / Fees due cards; City Grammar shows announcements and no fees (menu Home / Attendance / Announcements) |
| Child switcher | Al-Noor 360 | Choice kept across Home → Attendance → Fees on menu navigation |
| Calendar | 360, 1280 | 7 columns fit at 360 (39px cells), today ringed, legend with counts, ‹ › 44px. See fixes 3–4 |
| Parent fees | Al-Noor 360 | Cards with Total / Paid / Balance in 3 columns fit; arrears line; amounts `dir=ltr` |
| RTL (`dir="rtl"` forced) | 360 | Calendar runs Mon on the right, arrows mirror, amounts stay LTR, no overflow |
| Install / start | both | Manifest `start_url` `/?school=<slug>`, `display: standalone`, school theme colour. With a teacher or parent signed in: start_url → `/` → `/teacher` or `/parent` (two 307s), the role is kept |

Screenshots (`docs/handoffs/screenshots/0a-teacher-parent/`): `360-teacher-home-al-noor.png`, `360-attendance-30-rows-sticky-bar.png`, `360-attendance-confirm.png`, `360-attendance-saved-undo-in-bar.png` (after fixes 1–2), `360-parent-home-al-noor.png`, `360-parent-calendar.png` (before fix 3, 10px letters), `360-parent-fees.png`, `390-parent-home-city-grammar.png`, `1280-parent-calendar.png` (after fix 4). That is 9, one over the limit; `360-teacher-home-al-noor.png` can be dropped (I can't delete files here).

**Fixed (layout/a11y only)**
1. `components/teacher/mark-attendance.tsx`: the "Attendance saved… / Undo (m:ss left)" panel (and the "Undone" message) were rendered **at the top of the list**. A teacher saves from the sticky bar at the bottom of a 30–40 student class, so the confirmation and the Undo button were off-screen and out of thumb reach. They now render **inside the sticky bottom bar**, above the Save button. Checked at 360 with 30 rows: panel 600–736, Undo button 684–728 (44px), bar 587–800, while scrolled to the middle of the list.
2. Same file: selected P/A/L had only a light tint (about 1.1:1 against the white unselected buttons) and its border was removed. Selected now has a 2px border in its own dark text colour (`border-current`), so the state is clear in sunlight; the "not checked" Present keeps the 60% fade.
3. `components/parent/parent-attendance.tsx`: calendar status letter 10px → 12px (`text-xs`); still fits the 39px cell at 360.
4. Same file: each day cell had `aria-label` on a plain `div` with `aria-hidden` children, so screen readers read nothing. Added `role="img"` so "1: Present" is announced. Also capped the calendar card at `max-w-md`: at 1280 the square cells were ~130px and pushed the summary and legend below the fold (now 53px cells, legend visible).

Checks after fixes: `pnpm lint` pass, `pnpm typecheck` pass, `pnpm test` 43/43 pass, `pnpm build` pass, `pnpm e2e` **79/79** pass (incl. save + undo at 360 and 1280). Port 3100 free afterwards.

**Notes (not blocking, for fss-frontend / later)**
- With one class (City Grammar "Nursery A") there are no chips, so the class name is not shown anywhere on the marking screen. Show it under the title.
- The chosen child resets to the first child on a full reload (or when the installed app restarts). Keep the choice per device (e.g. localStorage) later.
- The role cookie has no max-age (session cookie), so an installed app on Android may sign out when it's closed. Real auth in M1 should keep phones signed in.
- Focus is not moved after Save / Undo; the panel is a `role=status` region, so screen readers hear it, which is enough for now.
- With a very long unchecked list the confirm text could be capped (e.g. "Ali, Ayesha and 27 others").
- In my DOM-cloned 30-row test, a Playwright click on Undo timed out ("element not stable": the bar re-renders every second while sticky). The e2e undo test passes at 360 and 1280, so this is a test-harness artefact, but QA should tap Undo once on a real phone.

**Verdict: PASS.**

## QA
_2026-12-22, fss-qa_

**Tests added** (only in `apps/web/e2e/teacher-parent.spec.ts`; the 5 frontend tests stay as they were)
| Test | Projects | Result |
|---|---|---|
| **Default-Present confirm + counts** (Al-Noor Class 1 A): tap L for Ali and A for Ayesha, and the counts read Present 3 / Absent 1 / Late 1. "Save attendance (5)" → "3 students were not checked" → **Check again** saves nothing. Ticking P on one untouched student lowers it to "2 students…" → **Yes, save** → saved | 360 | pass |
| **Marked + one record per day:** after the save, Home shows Class 1 A **Marked**. Reopening shows the same 5 marks (3/1/1) and "No changes to save" (disabled). One change → "Save changes (1)"; changing it back → disabled again | 360 | pass |
| **Undo on a touch phone at 360** (`hasTouch`, real `tap()`, on the real mock data): Class 4 A (already saved at 08:10). Change Hafsa, scroll to the bottom, tap "Save changes (1)". The Undo button **is in the viewport**, and a tap works. "Undone…" shows, the counts are back to the 08:10 marks, Hafsa is not Absent, and the bar is back to "No changes to save". Also ran it with `--repeat-each=3`: stable | 360 | pass |
| **Undo window** (fake clock): Undo shows ~5:00; after 4:30 it still shows `0:xx left`; after 5:05 "Parents have been notified." and no Undo button | 360 | pass |
| **Teacher scope:** home has exactly 2 classes. `?section=` set to another class of the school (`al-noor-cls-2-a`), another school's section, or `<script>` falls back safely to Class 1 A with 5 students. Page HTML (incl. the data sent to the browser) checked for fee/guardian/other-class data | 360 + desktop | **FAIL** (bug 1) |
| **Parent scope:** on `/parent`, `/parent/attendance` and `/parent/fees` the HTML has Hafsa but none of Fatima Malik, Usman Butt, Tariq Ahmed (F-002 guardian) or F-002. The fees page has no pay/edit/delete/remove/reverse button or link, no form or input, and shows the "Pay at the school office…" note | 360 + desktop | pass |
| **Announcements per module:** Al-Noor parent has no Announcements menu item and `/parent/announcements` → "Page not found". City Grammar parent: Announcements in the menu, no Fees, "Winter uniform" shows | 360 | pass |
| **Roles:** teacher → `/parent`, `/parent/fees`, `/parent/attendance`, `/admin`, `/admin/fees`, `/platform` all go to `/login`; parent → `/teacher`, `/teacher/attendance`, `/admin`, `/admin/students`, `/platform` all go to `/login` | 360 | pass |
| **No horizontal scroll at 360:** `/teacher`, `/teacher/attendance` (both classes), `/parent`, `/parent/attendance`, `/parent/fees` | 360 | pass |
| Child switcher kept across pages | n/a | already covered by the frontend test (Hafsa kept Home → Attendance → Fees) |

**Commands run (2026-12-22, repo root)**
- `pnpm lint`: pass
- `pnpm typecheck`: pass
- `pnpm test`: 8 files, **43/43 passed**
- `pnpm build`: pass
- `pnpm e2e`: **87 passed, 2 failed** (89). The only failure is the new teacher-scope test, in both projects (bug 1). Every slice 1–3 test still passes.
- Flake check, `pnpm --filter web exec playwright test --repeat-each=2`: **174 passed, 4 failed** (178). It is the same test, 2 x 2 projects, failing every time, so it is a real failure, not flaky. Nothing else failed.
- Afterwards nothing was listening on port 3100.

**Bugs**
1. **Fee data is sent to the teacher's browser.** Severity: medium. It breaks the slice rule "no fees" for the teacher, and RULES "a teacher sees no fee data". It is not visible on screen, but it is in the page data. **Owner: fss-frontend.**
   - Steps: sign in at `/login?school=al-noor` as **Teacher** → open `/teacher/attendance` → view the page source and search for `Tuition fee`.
   - Expected: the teacher page data has no fee information.
   - Actual: the HTML (RSC payload) has `fee_heads` ("Tuition fee", "Computer lab") and `fee_structures` with `amount_minor` per class, i.e. the whole school's fee tariff.
   - Cause: `lib/views.ts#teacherView` spreads `...data` and only empties `challans/items/allocations/payments`; `fee_heads` and `fee_structures` pass through.
   - Suggested fix: also return `fee_heads: []` and `fee_structures: []` in `teacherView`, and add both to the teacher-view unit test in `mocks/school-data.test.ts`.
   - Check after the fix: the e2e test "teacher sees only assigned sections and no fee or family data" should pass. It also checks challan numbers, receipts, guardian names and phones, and another class's student, which already pass.

**Notes (not blocking)**
- The parent view also receives the whole school's `fee_structures` (tariff per class) and the teacher's name in `session`. A parent may know the school's fees, so I did not mark this as a bug. Phase 0B: the API should return only what each screen needs.
- The teacher view still carries `attendance_today` (the school-wide count) and `session.parent_family_id` (an id only). Clean these up when bug 1 is fixed (fss-frontend's call).
- The mock classes have 5 students, so "after scrolling" at 360 is a short scroll. Undo was in view and a real tap worked every time. Recheck on a real phone with a 30-student class when real data comes (0B).
- The pwa-mobile notes (class name with a single class, child choice lost on reload, session cookie on installed apps, long confirm list) stay for later.

**Verdict: SEND BACK** to **fss-frontend** for bug 1 only. After the fix, run `pnpm test` and `pnpm e2e` again. I only need to re-run the teacher-scope test and the full suite once.

**How the owner can try it (after the fix)**
1. In `D:\FSS_LMS` run `pnpm install`, then `pnpm build` and `pnpm start`.
2. Open http://localhost:3000/login?school=al-noor and click **Teacher**. You see Class 1 A "Not marked" and Class 4 A "Marked".
3. Open **Class 1 A**. Tap **A** next to one student, then **Save attendance**. It asks about the students you didn't tap: choose **Yes, save**.
4. Tap **Undo** in the bottom bar within 5 minutes and the marks go back. Save again, then go Home: Class 1 A is now **Marked**.
5. Open **Class 4 A** (already saved). Change one student and you see **Save changes (1)**.
6. Sign out and click **Parent**. Switch between **Ayesha** and **Hafsa** at the top, then open Attendance (calendar) and Fees (read-only, no pay button).
7. Try City Grammar (http://localhost:3000/login?school=city-grammar → Parent): you see announcements, and there are no fees.
8. Phone size: press F12 in Chrome, turn on the device toolbar and set the width to 360.
9. To run the automatic tests: `pnpm e2e` (about a minute and a half).

### Retest 2026-12-22 (after frontend "Fix 2026-12-22 (send back from qa)")
- **Bug 1: fixed.** `lib/views.ts` is now an allow-list. The e2e test "teacher sees only assigned sections and no fee or family data" passes in both projects. The teacher page HTML has no `Tuition fee`, `Computer lab`, `fee_structures`, `amount_minor`, challan or receipt numbers, guardian names or phones, and no other class's students.
- **Parent HTML:** I added `fee_structures`, `fee_heads`, `attendance_today` and the teacher's name ("Saima Rafiq") to the parent leak check. None of them appears on `/parent`, `/parent/attendance` or `/parent/fees`.
- **Manual look** (production build on port 3101, Playwright Chromium at 360, Al-Noor; server stopped afterwards). All screens still show their data:
  - Teacher, Class 4 A: 5 students with their 08:10 marks (Present 4 / Late 1) and "No changes to save".
  - Parent home: Ayesha / Hafsa switcher. Hafsa shows "Present, marked at 08:10" and fees due Rs 7,400 (Overdue).
  - Parent fees: December Rs 3,700 + "Still due from before: November Rs 3,700" and November Overdue Rs 3,700. That adds up to the Rs 7,400 on the home page.
  - Admin dashboard: 29 students, attendance 93%, billed Rs 75,000, collected Rs 40,300, outstanding Rs 58,550, 5 overdue rows. These are the same as before the fix.

**Commands run (repo root)**
- `pnpm lint`: pass (`playwright-report/` and `test-results/` are now ignored by eslint)
- `pnpm typecheck`: pass
- `pnpm test`: 8 files, **43/43 passed**
- `pnpm build`: pass
- `pnpm e2e`: **89/89 passed** (slices 1–4)
- Flake check, `pnpm --filter web exec playwright test --repeat-each=2`: **178/178 passed**
- Afterwards nothing was listening on ports 3100 or 3101.

**Bugs:** none open. The earlier non-blocking notes still stand.

**Verdict: READY FOR OWNER.** The "how the owner can try it" steps above now apply as written.
