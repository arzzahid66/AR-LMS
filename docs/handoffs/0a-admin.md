# Handoff: Phase 0A slice 3: school admin (dashboard, students + registration, fees)

- **Milestone:** Phase 0A (clickable prototype, mock data)
- **Branch:** feature/phase-0a-prototype
- **Feature flag:** module keys `students`, `fees` (from mock `tenant_modules`; screens hidden when off, as in slice 1)
- **Goal (one line):** As school admin (and accountant for fees) the owner can click through the dashboard, find and register a student in 4 steps, generate a month's fee challans and collect a (partial) payment at the counter, all on mock data, in the school's own branding.
- **Scope (mock data only; shapes from `docs/DB-ARCHITECTURE.md`: `students`, `families`, `guardians`, `student_guardians`, `classes/sections`, `fee_heads`, `fee_challans`, `fee_challan_items`, `payments`, `payment_allocations`):**
  - **Mock data per school** (each of the 2 demo schools has its own students; the same student name may appear in both schools on purpose — never matched across schools): classes/sections, ~30 students per school, families with siblings, guardians, fee heads (tuition, transport, …), a few challans in different states (issued, partial, paid, overdue) for the current month, arrears from last month on some.
  - **`/admin` dashboard**: KPI cards (students, today's attendance %, this month's fees billed / collected / outstanding in Rs), a short "defaulters" list, quick links. Respect modules (no fee cards when `fees` is off). Accountant sees the fee parts.
  - **`/admin/students`**: list with search (name, admission no., guardian phone), class/section filter, status; phone cards / desktop table; empty state. Student detail page (profile, guardian, family siblings, fee summary).
  - **`/admin/students/new`**: 4-step registration wizard: (1) student details, (2) guardian/family (pick existing family in **this school only** or new), (3) class/section + admission no. (unique per school; show a validation error for a duplicate within the school), (4) review & save. react-hook-form + zod; clear simple-English errors; save adds to mock client state and shows success. Possible-duplicate hint (same name + DOB in this school) as a warning, not a block.
  - **`/admin/fees`**: challan list for a month (filter by class, status), challan detail showing lines per student/head, previous-balance lines, paid/balance **computed from allocations**. "Generate challans" for a class/month (mock: creates issued challans, preview first). **Counter collection**: find by challan no./admission no./family, enter amount (full or partial), method (cash/bank), receipt preview. Balance updates from the new allocation. **No edit/delete and no "mark as paid"**; show a "Reverse payment" action that adds a reversing entry (RULES R4). Amounts are `bigint`/integer paisa in mocks, shown via `formatRupees`.
  - Loading, empty and error states; all strings via i18n; works at 360px (collection screen is used at a counter on a phone/tablet too).
- **Out of scope:** PDF challan, discounts/waivers approval flow, online payments, real CSV import, attendance screens (slice 4), History/audit tab (just a placeholder link is fine), real persistence/API.
- **Status:** backend n/a · frontend ☑ · pwa-mobile ☑ · security n/a (Phase 0A) · qa ☑ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

## Backend
Skipped in Phase 0A (AGENTS.md).

## Frontend
_2026-12-22, fss-frontend_

**What was built** (all in `apps/web`, on the existing shell; new deps `zod` 4.6.7, `react-hook-form` 7.94.0, `@hookform/resolvers` 7.0.25):
- Mock data `mocks/school-data.ts` (types in `mocks/school-types.ts`, shaped like `classes/sections`, `families`, `guardians`, `students`, `fee_heads`, `fee_structures`, `fee_challans`, `fee_challan_items`, `payments`, `payment_allocations`). Each demo school has its own data: 5 classes / 6 sections, 30 students (1 inactive), 20 families (10 with two children in different classes), one guardian per family. "Ayesha Khan" and admission nos. `1001…1030` exist in **both** schools on purpose. Ledger: November challans for every active student (some unpaid → overdue, some part paid), December challans for every class except the last (so "Generate" has work), with "previous balance" lines for unpaid November. The ledger is built with `lib/fees.ts`, so the mock numbers follow the same rules as the screens. Fixed prototype "today" = 2026-12-22.
- Fee rules `lib/fees.ts` (pure functions): total = own lines; paid = sum of allocations; balance = total − paid; status (paid / overdue / part paid / unpaid) is derived; "to pay now" = balance + live balance of carried challans; a payment is split oldest challan first; a reversal is a **new** payment with negative amount + negative allocations (`reverses_payment_id`, reason required, cannot reverse twice or reverse a reversal); `buildChallans` adds previous-balance lines and skips students who already have the month. Nothing is ever edited or deleted. No "mark as paid".
- Money: integer paisa (`number`, checked with `Number.isSafeInteger`; non-integers throw), shown with `formatRupees`. New `parseRupees("1,250.50") → 125050` (string math, no floats).
- State: `components/admin/school-store.tsx` keeps **this school's** data (passed from the `(admin)` layout) in React state, so new students, challans, payments and reversals show on every admin page while you click around. A full reload resets them ("Prototype: changes are not saved" note on the form screens).
- Screens:
  - `/admin` dashboard: KPI cards (students, attendance today %, fees billed / collected this month, outstanding), "Overdue fees" top 5, quick links. Each block only when its module is on; the accountant sees only the fee parts and quick links.
  - `/admin/students`: search (name, admission no., guardian phone with or without dash), class/section and status filters (default Active), count, empty state with "Clear filters". Phone cards / desktop table.
  - `/admin/students/[id]`: profile, family + guardian (tap-to-call), siblings in this school, fee summary with challan links (only when fees is on), History placeholder text.
  - `/admin/students/new`: 4 steps, each its own react-hook-form + zod form: (1) student details, (2) existing family **of this school** or new guardian, (3) class/section + admission no. (pre-filled with next number; duplicate in this school is an error), (4) review → Save → success with "Open profile" / "Register another". Possible duplicate (same name + DOB in this school) shows as a yellow warning from step 2 on; it does not block.
  - `/admin/fees`: month / class / status filters, challan list (phone cards / desktop table), buttons to Collect and Generate.
  - `/admin/fees/challans/[id]`: lines, total, paid (from payments), balance, previous-balance block (links to the original challan, live amount due, "To pay now"), payments with receipt no., method, time, and per payment "Reverse payment" → reason (zod, min 5 letters) → reversal row; reversed payment shows "Reversed by R-…".
  - `/admin/fees/generate`: class + month + due date (zod) → preview list (with previous balance per student) → "Issue N challans" → success.
  - `/admin/fees/collect` (also `?challan=<id>` from the challan page): find by challan no., admission no. or family no. (exact, this school only) → latest challan with something due → amount (default full, "Full" button, part allowed, not more than due), cash/bank (bank needs a reference) → receipt preview showing where the money goes (oldest first) and what is left → Confirm → receipt with new balance.
- Guards: every new page calls `lib/section-guard.ts#requireSection` ("Page not found" when the role's menu lacks the section or the module is off; other roles are already sent to `/login` by the layout). UI only; the API enforces from 0B.
- States: loading = existing `admin/loading.tsx`; new `admin/error.tsx` keeps the school header; empty states on students, challans, collect search, generate ("everyone already has a challan"), payments, siblings, defaulters.
- Theme: status colours are new CSS tokens in `globals.css` (`--success/--warning/--danger` + foregrounds), not hard-coded classes, so a school theme can override them. Primary colour = school brand as before.
- Shared bits: `components/ui/field.ts` (44px, 16px input style), `components/ui/form-field.tsx` (label + error + `aria-invalid/aria-describedby`), `lib/school.ts` (name/section labels, in-school search, next challan/receipt no.), `lib/student-schema.ts` (zod rules), `lib/format.ts#formatMonth`.

**Routes and roles**
| URL | Roles | Module |
|---|---|---|
| `/admin` | admin, accountant (fee parts only) | per block |
| `/admin/students`, `/admin/students/new`, `/admin/students/<id>` | admin, accountant (students is in the accountant menu from slice 1) | `students` |
| `/admin/fees`, `/admin/fees/challans/<id>`, `/admin/fees/generate`, `/admin/fees/collect` | admin, accountant | `fees` |
City Grammar has `fees` off: no fee cards, no fee summary on students, `/admin/fees/*` → "Page not found".

**How to open locally**
- `pnpm install`, `pnpm build`, `pnpm start` → http://localhost:3000/login?school=al-noor → **School admin** or **Accountant**. No passwords.
- Try: Students → search `03004512300` (Ayesha + Hafsa Khan); Register student → Next with empty fields; admission no. `1001` (taken); Fees → Collect → `1003` (Fatima Malik, Rs 2,500) or `1006` (Usman Butt, has November arrears) → pay part → Open challan → Reverse payment; Fees → Generate → Class 5.

**Checks (2026-12-22, repo root)**
- `pnpm lint`: pass. `pnpm typecheck`: pass.
- `pnpm test`: 6 files, **28/28** pass. New: `lib/fees.test.ts` (balance from allocations, status, non-integer rejected, partial payment oldest-first, over/zero/fraction refused, reversal adds rows and restores balance, no double reversal / reversal of reversal / empty reason, arrears lines + skip existing month, month summary + defaulters), `lib/money.test.ts` (`parseRupees`), `mocks/school-data.test.ts` (schools separate, same name in both, admission no. unique per school, all 4 statuses present, duplicate admission no. only within the school).
- `pnpm build`: pass. `pnpm e2e`: **55/55** pass (incl. new `e2e/admin.spec.ts`, 6 tests: dashboard per module, students search/empty, registration with errors + duplicate + save, partial payment + reversal, generate for Class 5, teacher blocked). Port 3100 free afterwards.
- Own check on the production build (`next start -p 3101`, stopped by PID) at 360 and 1280: dashboard (admin + accountant), students, student detail, registration (incl. errors), fees, generate, collect (amount, preview, receipt), challan detail: no horizontal scroll; no button/link/input under 44px (the back link was 43.x wide; fixed with `min-w-11`).

**Assumptions**
- Money is integer `number` paisa in mocks/state (passes as JSON to the client); safe up to Rs 90 trillion. `formatRupees` still accepts `bigint`.
- One challan per student (`family_id` null). Family no. search at the counter lists each child's latest challan. Family vouchers come later.
- A payment is applied oldest challan first (carried challans, then the current one). Overpayment / advance is refused.
- A reversal reverses the **whole** receipt (all its allocations), with a mandatory reason; the reversing receipt gets its own receipt no.
- Status order: paid > overdue (past due with balance) > part paid > unpaid. A carried challan's own status stays overdue until paid.
- `students.section_id` stands in for the current `enrollments` row; one guardian per mock family (`student_guardians` implied by family).
- Registration: last name required; DOB must make the student 2–25 years old; Form-B / CNIC optional in `12345-1234567-1` format; phone `03XX-XXXXXXX` (dash optional). New students start Active, admitted today.
- Generate: due date must be today or later; issue date = today; the fee heads come from the class fee structure (tuition, plus computer lab from the 3rd class up).
- The accountant can also register students (students is in the accountant menu from slice 1). Change in `lib/nav.ts` if not wanted.
- "Today's attendance %" is a fixed mock number (attendance screens are slice 4).

**What fss-pwa-mobile should check**
- 360x800: `/admin/fees/collect` end to end (counter use on a phone): search field, result buttons, amount row (input + "Full"), cash/bank radios, preview, receipt. Also with `1006` (arrears split over two challans).
- Registration wizard at 360: date input on Android/iOS, radio "chips", error text under fields, step bar; the on-screen keyboard (`inputMode` numeric / tel / decimal).
- Challan detail at 360: the "Reverse payment" inline form and long receipt/reason text.
- Students and challan lists at 360 and 768 (md switch from cards to table); dashboard KPI grid (2 columns at 360, long rupee values like "Rs 58,550").
- The admin menu row at 360 now often starts on "Students"/"Fees" sub-pages: check the active pill scrolls into view on `/admin/fees/collect` etc. (the slice-2 sub-page active rule applies).
- Contrast of the new status tokens (success/warning/danger foreground on their backgrounds) and that invalid inputs are visible enough (red text under the field; border change is subtle).

### Fix 2026-12-22 (send back from pwa-mobile)
1. **Form-B / CNIC on the iOS number pad.** `lib/student-schema.ts`: dashes are now optional (`/^(\d{5})-?(\d{7})-?(\d)$/`), and the zod schema transforms the value to `35202-1234567-1` (`normaliseCnic`). The saved student / guardian and the review step show the dashed form. Inputs keep `inputMode="numeric"`. The hint and error texts now say "13 digits, like 35202-1234567-1 (dashes optional)". New `lib/student-schema.test.ts`: `"3520212345671"` → `35202-1234567-1` (Form-B and guardian CNIC), the dashed form and empty value are kept, and wrong length or letters are rejected.
2. **Receipt links every challan.** `components/admin/collect-fee.tsx`: on the receipt, each "where the money went" line links to its challan (44px rows), including the older arrears challan, where that part of the payment can be reversed. "Open challan" (the current one) stays.
- e2e: the registration test now types the Form-B number without dashes and checks the review shows `35202-1234567-1`. New test: collect Rs 2,000 for `1006` → receipt links `CH-2611-0006` (Rs 1,500) and `CH-2612-0006` (Rs 500) → the older challan opens with "Reverse payment".
- I did not touch the files pwa-mobile edited (`globals.css`, `challan-list.tsx`, `challan-detail.tsx`).
- Checks: `pnpm lint` pass, `pnpm typecheck` pass, `pnpm test` 7 files **31/31**, `pnpm build` pass, `pnpm e2e` **57/57** (production build; port 3100 free afterwards).

## PWA / Mobile
_2026-12-22, fss-pwa-mobile_

**How checked:** `pnpm build` + `next start -p 3100` (stopped by PID), Playwright Chromium. DOM checks for horizontal overflow, any visible `a/button/select/input` under 44x44, input `type`/`inputmode`/font size, `aria-invalid` + error text, focus after actions.

| Screen | Sizes | Result |
|---|---|---|
| Dashboard admin, Al-Noor | 360 | 2-column KPI grid, "Rs 58,550" fits; overdue list and quick links OK |
| Dashboard accountant, Al-Noor | 390 | Fee KPIs + overdue + Register/Collect links only; menu Dashboard/Fees/Students |
| Dashboard admin + accountant, City Grammar (fees off) | 360 | No fee cards/links; accountant sees only "Quick links → Register student" |
| Collect `1006` (arrears) and `1003` | 360 | Find (`type=search`, 16px) → result button → amount pre-filled (`inputmode=decimal`, 16px) + "Full" → Cash/Bank chips 44px → preview ("Goes to (oldest first)", left to pay) → Confirm → receipt in a `role=status` region. About 4 taps for a full payment; all on one phone screen; "Fees" menu pill in view |
| Challan detail + reversal | 360 | Reverse form inline, reason 44px/16px, empty reason → red error text + focus to field; long reason wraps; reversal row "-Rs 1,500", "Reversed by R-…" |
| Register wizard, 4 steps | 360 | Labels on every field, 16px inputs (no iOS zoom), `type=date` DOB with `max`, phone `type=tel`, radio chips 44px, step bar + "Step N of 4" text, scroll back to top on each step, errors under fields and focus on the first error. Review step OK |
| Students list | 360, 768 | Cards at 360; table fits at 768 (463px, 5 columns) |
| Fees list | 360, 768, 1280 | See fix 2 |
| RTL (`dir="rtl"` forced) | 360 | Layout mirrors; positive "Rs 40,300" stays correct; negative amount see fix 3 |
| Status tokens | n/a | success `#14532d` on `#dcfce7`, warning `#78350f` on `#fef3c7`, danger `#7f1d1d` on `#fee2e2`: all well above 7:1 |

Screenshots (`docs/handoffs/screenshots/0a-admin/`): `360-dashboard-admin-al-noor.png`, `360-dashboard-admin-city-grammar.png`, `360-collect-preview.png`, `360-challan-reversal.png`, `360-register-step1-errors.png` (after fix 1, red borders), `360-register-step4-review.png`, `768-fees-cards.png` (after fix 2), `1280-fees-table.png`.

**Fixed (layout/CSS only)**
1. `app/globals.css`: the global `* { border-color: var(--border) }` was **unlayered**, so it beat every Tailwind border-colour utility (Tailwind v4 utilities live in `@layer utilities`). Effect: invalid fields never got the red border (`aria-[invalid=true]:border-danger-foreground` was computed as `#e5e5e5`), and the checked Cash/Bank and registration radio chips never got `border-primary`. Moved the rule into `@layer base`. Checked: invalid border is now `#7f1d1d`, checked chip border is the school colour.
2. `components/admin/challan-list.tsx`: at 768 the 7-column challan table got 463px next to the sidebar, so challan nos. and "Rs 2,500" broke over 2-3 lines and the Month select cut off "December 202". The cards/table switch and the 3-column filter grid now start at `lg` (1024), like the platform schools list; challan no. and amount cells are `whitespace-nowrap`. At 1280 the table is 975px with single-line rows.
3. `components/admin/challan-detail.tsx`: payment amounts are wrapped in `<span dir="ltr">`. In RTL a reversal "-Rs 1,500" showed as "Rs 1,500-".

Checks after fixes: `pnpm lint` pass, `pnpm typecheck` pass, `pnpm test` 28/28 pass, `pnpm build` pass, `pnpm e2e` 55/55 pass. Port 3100 free afterwards.

**Sent back to fss-frontend**
1. **Form-B no. and guardian CNIC can't be typed on iPhone.** Both inputs use `inputMode="numeric"`, but `lib/student-schema.ts` requires the dashes (`/^\d{5}-\d{7}-\d$/`). The iOS numeric keypad has no "-" key, so a valid value can't be entered there (Gboard has a dash, iOS doesn't). Fix: keep `inputMode="numeric"`, make the dashes optional in the schema (e.g. `/^\d{5}-?\d{7}-?\d$/`), and save/show the number in the dashed form (`35202-1234567-1`). Add a unit test for "3520212345671".

**Notes (not blocking)**
- Focus is lost to `<body>` in three places: after picking a challan in Collect, after "Reverse payment" opens the reason form, and after each wizard step change. Screen-reader users get no cue. Later: move focus to the new card heading / reason field / step text (`tabIndex={-1}` + `focus()`).
- The receipt's "Open challan" link goes to the current challan, but a payment that went to an older (arrears) challan can only be reversed from that older challan. Counter staff may not find it. Consider linking each allocation line on the receipt to its challan.
- The "Choose the family" select lists every family; fine for 20, but with hundreds it needs search (real API).
- The City Grammar accountant dashboard is almost empty (fees off): only "Register student". Maybe a one-line note, or keep as is.
- `formatRupees` output in Urdu sentences: when `ur` is added, render money through a small component that isolates it (`<bdi dir="ltr">`) so every negative amount stays correct, not just the one on the challan page.
- DOB uses the native date picker (fine on Android/iOS). The 360 menu row shows "Fees" fully when on fee pages.

**Verdict: SEND BACK** to fss-frontend for item 1 only (Form-B/CNIC on iOS). After it's fixed, I only need a quick recheck of step 1 and step 2 of the wizard.

### Recheck 2026-12-22 (after frontend "Fix 2026-12-22")
Production build (`next start -p 3100`, stopped by PID), Playwright Chromium.
- **390x844, wizard steps 1-2:** Form-B input still `inputmode=numeric`, 16px, 44px; hint "13 digits, like 35202-1234567-1 (dashes optional)". Typed `3520212345671` key by key (digits only, as on the iOS number pad) → step 1 accepted. Step 2 new family: guardian CNIC `3520298765431` (no dashes) → accepted. Review step shows **Form-B no. 35202-1234567-1**. No horizontal overflow.
- **360x800, receipt links:** collected Rs 2,000 for `1006` → receipt lists `CH-2611-0006 · November 2026 · Rs 1,500` and `CH-2612-0006 · December 2026 · Rs 500`, each a full-width 294x44 link to its own challan; "Open challan" still there. No target under 44px, no overflow. Screenshot `360-collect-preview.png` was replaced with this receipt view (keeps the set at 8).
- My earlier CSS/layout fixes are untouched (frontend didn't edit those files).

**Verdict: PASS.** The non-blocking notes above (focus after actions, family select at scale, money isolation for Urdu) stay for later slices.

## QA
_2026-12-22, fss-qa_

**Tests added** (only in `apps/web/e2e/admin.spec.ts`, after the 7 frontend tests, which stay as they were)
| Test | Projects | Result |
|---|---|---|
| **Two schools, same records:** admission no. 1001 is "Ayesha Khan" in both schools. A search by name and by `1001` gives 1 result in each school: Al-Noor shows Class 1 A / Imran Khan and never Nursery A / Waqas Khan, and City Grammar the other way round. The other school's student id by URL → "Page not found" | 360 + desktop | pass |
| **Admission no. unique within the school** (City Grammar): `1030` (this school's inactive student) is blocked; a wrong format is blocked; after saving `3001`, "Register another" with `3001` is blocked. The wizard also checks: the age error (DOB under 2 years); the possible-duplicate warning (Ayesha Khan with the same DOB, "1001, Nursery A") does not block; "Please choose a family."; the family list has this school's guardians only (no Al-Noor "Imran Khan"); "Please choose a class and section." | 360 | pass |
| **Payments to the paisa** (Al-Noor accountant, 1003 Fatima Malik, Rs 2,500): Rs 2,500.01 refused ("more than what is due"); Rs 0 refused; Rs 1,000.50 → balance Rs 1,499.50; Rs 499.50 → Rs 1,000; the search now shows Rs 1,000; **Full** → Rs 0; searching 1003 again → "Nothing to collect". 1006 Usman Butt full Rs 4,000 → receipt CH-2611-0006 Rs 1,500 + CH-2612-0006 Rs 2,500, balance Rs 0 | 360 + desktop | pass |
| **Arrears oldest first:** 1006 part payment Rs 1,000 → the preview puts all of it on CH-2611-0006 (November), nothing on December; Rs 3,000 left | 360 | pass |
| **Reversal:** pay Rs 1,000 + Rs 500 → balance Rs 1,000. Reason "abc" refused; "Cheque bounced" → reversal row −Rs 1,000. The reversed payment and the reversal have no Reverse button (2 → 1). Paid (from payments) Rs 500, balance back up to Rs 2,000. On the challan page, `/admin/fees` and `/admin/fees/collect` there is no button or link named edit / delete / remove / mark as paid | 360 + desktop | pass |
| **Accountant dashboard:** fee KPIs + Overdue fees + Collect fee link; no Students or Attendance KPI | 360 + desktop | pass |
| **City Grammar (fees off):** no Collect/Generate links on the dashboard; the student profile has no fee summary; `/admin/fees`, `/collect`, `/generate`, `/challans/<id>` → "Page not found" (admin and accountant) | 360 | pass |
| **Parent kept out:** `/admin`, `/admin/students`, `/admin/students/new`, `/admin/fees`, `/admin/fees/generate` → `/login` (the teacher case is already a frontend test) | 360 | pass |
| **No horizontal scroll at 360:** dashboard, students, student detail, register, fees, collect, generate, challan detail | 360 | pass |

**Commands run (2026-12-22, repo root)**
- `pnpm lint`: pass
- `pnpm typecheck`: pass
- `pnpm test`: 7 files, **31/31 passed**
- `pnpm build`: pass (all `/admin/students/*` and `/admin/fees/*` routes)
- `pnpm e2e`: **70/70 passed** (54.1 s, production build). Split: slice 1 `shell.spec.ts` 28, slice 2 `platform.spec.ts` 16, slice 3 `admin.spec.ts` 26. Slices 1 and 2 still pass.
- Flake check, `pnpm --filter web exec playwright test --repeat-each=2`: **140/140 passed**
- Afterwards nothing was listening on port 3100.

While writing the tests I had a few failures. All of them were **mistakes in my own tests**, not app bugs:
- "Waqas Khan" heads two City Grammar families.
- The preview header also names the current challan.
- Two reverse forms can be open at once, so my locator clicked the wrong one.
- "To pay now" only shows when there are arrears.
I fixed each test.

**Bugs:** none found.

**Notes (not blocking)**
- Cross-school duplicate admission numbers can't be shown in e2e: both schools use 1001–1030, and switching school reloads the client state. `mocks/school-data.test.ts` covers "duplicate only within the school". Phase 0B must test this against the API, with a unique `(tenant_id, admission_no)`.
- More than one "Reverse payment" form can be open at once on a challan, and each submit button has the same name. This is fine for sighted users. Later (fss-frontend): one open form at a time, or name the button "Reverse R-00037".
- The pwa-mobile notes (focus after actions, family select at scale, money isolation for Urdu) stay for later.

**Verdict: READY FOR OWNER**

**How the owner can try it**
1. In `D:\FSS_LMS` run `pnpm install`, then `pnpm build` and `pnpm start`.
2. Open http://localhost:3000/login?school=al-noor and click **School admin**. No password: everything is sample data.
3. **Students:** search `Ayesha Khan`, and you get one student in Class 1 A. Now switch to City Grammar (http://localhost:3000/login?school=city-grammar → School admin) and search again: a different Ayesha Khan, in Nursery A. Each school only sees its own students.
4. **Register student:** click Next on empty fields to see the errors. On step 3, type admission no. `1001` and see that it is already used in this school.
5. **Fees (Al-Noor, sign in as Accountant):**
   - Go to Fees → Collect fee → type `1003` → pay `1000`. The balance becomes Rs 1,500.
   - Collect another → `1003` → click **Full** → the balance becomes Rs 0.
   - Try `1006`: it has an unpaid November challan, and the money goes to November first.
6. **Reverse:** on the receipt click **Open challan**, then **Reverse payment**. A reason is required. After you reverse, the balance goes back up, and both entries stay in the list. Nothing can be edited or deleted.
7. City Grammar has fees switched off: no fee cards or menu, and `/admin/fees` shows "Page not found".
8. Refresh the page and everything resets: this is a prototype and nothing is saved.
9. Phone size: press F12 in Chrome, turn on the device toolbar and set the width to 360.
10. To run the automatic tests: `pnpm e2e` (about a minute).
