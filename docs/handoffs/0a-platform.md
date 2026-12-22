# Handoff: Phase 0A slice 2: Super Admin console (schools + per-school modules + feature flags)

- **Milestone:** Phase 0A (clickable prototype, mock data)
- **Branch:** feature/phase-0a-prototype
- **Feature flag:** n/a (platform console is ours, not a school module)
- **Goal (one line):** The owner can open the platform console as super admin, see all schools in one place, open a school, switch its modules on/off, and move a feature flag through off → pilot → general → retired, all on mock data.
- **Scope (RULES R9, mock data only):**
  - `/platform/schools`: list of all schools with search (name/subdomain), status badge (trial / active / suspended), plan, branches count, students/staff counts, last activity. Phone: cards; desktop: table. Add a few more mock schools (5–6 total; keep the existing two as they are) so the list feels real. Mock data shaped like `tenants`, `subscriptions`, `plans`, `tenant_modules` (see RULES R9 data list and `docs/DB-ARCHITECTURE.md`).
  - `/platform/schools/[slug]`: school detail with branding preview (logo, name, colour), plan, status, and a **module toggles** list (students, attendance, fees, announcements, …) with simple limits shown (e.g. students cap). Toggling changes in-memory/client state only (prototype); show a clear "prototype: not saved" note. Suspend / reactivate button (mock).
  - `/platform/feature-flags`: list of flags with stage (off / pilot / general / retired), pilot schools chips, and actions to change stage and pick pilot schools (mock state). New flags start `off`.
  - `/platform` home: small summary (number of schools by status, flags in pilot) linking to the pages above.
  - Loading, empty (e.g. search with no results) and error states. All strings via i18n. Works at 360px.
- **Out of scope:** create/onboard school wizard, plans editor, billing/invoices, impersonation, announcements, 2FA, real persistence or API, the school-side effect of toggles (school menus keep reading their own mock modules; wiring both to one store is fine only if trivially small, otherwise note it).
- **Status:** backend n/a · frontend ☑ · pwa-mobile ☑ · security n/a (Phase 0A) · qa ☑ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

## Backend
Skipped in Phase 0A (AGENTS.md).

## Frontend
_2026-12-22, fss-frontend_

**What was built** (all in `apps/web`; reuses the slice-1 shell, nav, `Card`/`Button`, i18n):
- Mock data `mocks/platform.ts`: `mockPlans` (Basic/Standard/Premium), per-school `subscription` + `usage` (branches, students, staff, last activity), `mockFeatureFlags` (`key, stage, description`) and `mockFeatureFlagTenants` (`flag_key, tenant_id`), shaped like `plans`, `subscriptions`, `feature_flags`, `feature_flag_tenants`. `mockPlatformSchools` = the two demo schools from `mocks/tenants.ts` (unchanged) + 4 console-only schools (Bright Future Academy, Green Valley School [suspended], Sunrise Girls High School [trial], Hilltop Model School). Their logos: `public/mock/logos/<slug>.svg`. Unit test: `mocks/platform.test.ts`.
- `/platform`: summary cards: school count with a count per status (active / trial / suspended), flag count and flags in pilot. Each card links to its page.
- `/platform/schools`: search by name or subdomain (client filter), "N of M schools" count, empty state with "Clear search". Phone: cards. md+: table (school + subdomain, status badge, plan, branches, students, staff, last activity). Each row/card opens the detail page.
- `/platform/schools/[slug]`: back link, name + status badge, subdomain, plan + start date, Suspend / Reactivate button (suspended shows a red note), branding preview (header bar in the school's own colour + logo + name, colour hex, Powered-by on/off), usage (branches, students / cap, staff, last activity), module list with an on/off switch per module and its limits ("Students cap: 1,500" or "No limits"). Unknown slug → "Page not found".
- `/platform/feature-flags`: one card per flag: key, description, Stage select (Off / Pilot / General / Retired) and a one-line summary. In Pilot, a "Pilot schools" chip list (toggle buttons, `aria-pressed`); with none picked, a warning asks for at least one.
- All changes (module switches, suspend, flag stage, pilot schools) are **local React state only**. A dashed "Prototype: changes are not saved" note is shown on the detail and flags pages; a reload resets them. The school-side menus still read `mocks/tenants.ts` (not wired to the console; that comes with the real API).
- New shared bits: `components/ui/switch.tsx` (button `role="switch"`, 44px target, RTL-aware knob), `components/platform/status-badge.tsx`, `components/platform/prototype-note.tsx`, `lib/format.ts` (`formatCount`, `formatDate`, `formatDateTime`; fixed `Asia/Karachi` zone so server and browser render the same text).
- States: loading = existing `platform/loading.tsx`; new `platform/error.tsx` (re-exports the app error screen, keeps the console header/menu); empty = schools search, flags "pick a pilot school".
- Small shared change: `components/nav-links.tsx` keeps a section's menu item active on its sub-pages (e.g. "Schools" on `/platform/schools/al-noor`). Area homes (`/admin`, `/platform`) still match exactly. `AreaHome` lost its now-unused `platform` prop.
- No `?school=` links were added (all console links are plain paths, so `next/link` is safe).

**Routes and roles**
| URL | Roles | Notes |
|---|---|---|
| `/platform` | super_admin | summary |
| `/platform/schools` | super_admin | list + search |
| `/platform/schools/<slug>` | super_admin | slugs: `al-noor`, `city-grammar`, `bright-future`, `green-valley`, `sunrise-girls`, `hilltop-model` |
| `/platform/feature-flags` | super_admin | stages + pilot schools |
Any other role → `/login` (existing `(platform)` layout guard). Flag key: n/a (platform console).

**How to open locally**
- `pnpm install`, `pnpm build`, `pnpm start` → http://localhost:3000/login → **Super admin** (in the dashed "prototype only" card). No passwords, no seed users.
- Try: search "grammar" / "zzz"; open Green Valley (suspended) → Reactivate; open City Grammar → switch Fees on; Feature flags → `fees.online_payment` → Pilot → pick a school → General.

**Checks (2026-12-22, repo root)**
- `pnpm lint`: pass. `pnpm typecheck`: pass. `pnpm test`: 4 files, **12/12** pass. `pnpm build`: pass (new routes `/platform/schools`, `/platform/schools/[slug]`, `/platform/feature-flags`).
- `pnpm e2e`: **36/36** pass (existing 28 + new `e2e/platform.spec.ts`, 4 smoke tests x 2 projects). Port 3100 free afterwards.
- Own check on the production build (`next start -p 3101`, stopped by PID): at 360 and 1280 on `/platform`, `/platform/schools`, `/platform/schools/green-valley`, `/platform/schools/al-noor`, `/platform/feature-flags`: no horizontal scroll, no visible `a/button/select/input` smaller than 44x44, right menu item active.

**Assumptions**
- Extra schools are console-only, so the login switcher and school-side behaviour from slice 1 are unchanged (still 2 demo schools).
- Reactivate always returns the school to **active** (even if it was on trial before); in 0B the API decides from the subscription.
- Any stage can be picked from any stage (including back to Off, the "kill switch"). Pilot schools are kept when you leave Pilot, so going back restores them.
- No "create flag" form: not in the listed scope. New flags start `off` in the data (`fees.online_payment` shows this).
- Limits are shown, not edited. Only `students_cap` has a label; other limit keys would show as `key: value`.
- Status badge and the suspended note use fixed Tailwind colours (amber/green/red). This is our console, never school-facing, so R5.6 theme tokens were not used there.
- Plan names and flag descriptions are data (from the API later), so they are not i18n keys.

**What fss-pwa-mobile should check**
- 360x800: schools cards (long name "Sunrise Girls High School" + badge), detail page switches (whole switch is the target; "On/Off" text next to it), flags page chip list (6 chips wrap; long flag keys use `break-all`), Stage `<select>` on Android/iOS.
- 768 (md breakpoint): the schools table appears; check it fits next to the sidebar (it scrolls inside its own box if not).
- RTL: the switch knob (`rtl:-translate-x-5`) and the back arrow (`rtl:rotate-180`).
- Search input uses `text-base` (16px) so iOS does not zoom on focus.

## PWA / Mobile
_2026-12-22, fss-pwa-mobile_

**How checked:** `pnpm build` + `next start -p 3100` (stopped by PID), Playwright Chromium as super admin. DOM checks for horizontal overflow and any visible `a/button/select/input` under 44x44.

| Page | Sizes | Result |
|---|---|---|
| `/platform` | 360 | OK: status counts as badges + numbers, cards link through |
| `/platform/schools` | 360, 768, 1280 | 360: cards; long name truncates and the status badge stays visible (tested with a 60-char name). 1280: table fits (990px), row links 44px. 768: see fix 1 |
| Search "zzz" | 360 | Empty state + "Clear search" (44px); count "0 of 6 schools" is in a live region; input has a real `<label>`, `type=search`, 16px font (no iOS zoom) |
| `/platform/schools/green-valley` | 360 | Suspended badge, red note, Reactivate full width; 4 switches 92x44 with "On/Off" text; toggling works (`aria-checked` + text update); "Schools" stays active in the menu |
| `/platform/schools/al-noor` | 360, 390 | OK; RTL see fix 2 |
| `/platform/feature-flags` | 360 | 5 Stage selects 44px tall, 16px font, labelled; chips 44px, selected = dark fill + ✓ (not colour only); Off → Pilot shows the "pick at least one" warning; long keys wrap; no overflow |
| RTL (`dir="rtl"` forced) | 360, 390 | Menu, header, back arrow (`→`), cards and switches mirror correctly (On knob moves to the start side) |
| Manifest | all | Console has no `<link rel="manifest">`, theme colour `#171717` |

Screenshots (`docs/handoffs/screenshots/0a-platform/`): `360-platform-home.png`, `360-schools-cards.png`, `360-schools-empty-search.png`, `360-school-detail-green-valley.png`, `360-school-detail-al-noor-rtl.png` (taken **before** fix 2: shows the reversed "1,500 / 1,240"), `360-feature-flags.png`, `768-schools-cards.png` (after fix 1), `1280-schools-table.png`.

**Fixed (layout only)**
1. `components/platform/schools-list.tsx`: cards ↔ table switch moved from `md` (768) to `lg` (1024). At 768 the table (666px) got only 478px next to the 240px sidebar, so Staff and Last activity were hidden behind a sideways scroll. Tablets now get the cards; desktop keeps the table.
2. `components/platform/school-detail.tsx`: the usage value "1,240 / 1,500" is wrapped in `<span dir="ltr">`. In RTL the bidi algorithm showed it as "1,500 / 1,240" (count and cap swapped). `Stat.value` type widened to `ReactNode`.

Checks after fixes: `pnpm lint` pass, `pnpm typecheck` pass, `pnpm test` 12/12 pass, `pnpm build` pass, `pnpm e2e` 36/36 pass. Port 3100 free afterwards.

**Notes (not blocking, for later)**
- All five Stage selects have the same accessible name "Stage"; a screen reader user hears "Stage, Pilot" with no flag name. Suggest (fss-frontend, later) `aria-describedby` to the flag key, or a label "Stage for {key}".
- Selected pilot chips' accessible name starts with "✓"; `aria-pressed` already says it, so the ✓ could be `aria-hidden`.
- Switch "off" track (`bg-neutral-300` on white) is ~1.5:1; acceptable because "On/Off" text sits next to it, but use a darker track if the text is ever removed.
- In RTL, English dates like "22 Dec 2026, 09:15" reorder; with Urdu month names (when `formatDateTime` gets a locale) this goes away. Check again when `ur` is added.
- On phones the pilot chips stack one per row (6 rows per flag in Pilot); fine for 6 schools, but with many schools this list will need search/select instead of chips (later, with the real API).
- `/favicon.ico` 404 on the console (no icon by design, from slice 1).

**Verdict: PASS.**

## QA
_2026-12-22, fss-qa_

**Tests added** (only in `apps/web/e2e/platform.spec.ts`; the frontend's 4 smoke tests are kept as they were):
| Test | Projects | Result |
|---|---|---|
| School admin, accountant, teacher and parent are each sent to `/login` from `/platform`, `/platform/schools`, `/platform/schools/green-valley`, `/platform/schools/al-noor` and `/platform/feature-flags` | 360 + desktop | pass |
| Schools list: cards at 360 (6 cards, table hidden), table at 1280 (header + 6 rows). Search by subdomain `bright-future` → "1 of 6", then opening it goes to the detail page | 360 + desktop | pass |
| Green Valley (suspended): the red note shows, Reactivate removes it, and the button turns into "Suspend school" | 360 | pass |
| Flags: Off → Pilot shows the warning; picking City Grammar (`aria-pressed=true`) removes it; unpicking brings it back | 360 | pass |
| None of the 4 console pages has `<link rel="manifest">`; `theme-color` is `#171717` | 360 | pass |
| No horizontal scroll at 360 on the 4 console pages | 360 | pass |
| Already covered by the smoke tests (kept): name search, the "zzz" empty state, Clear search; a module switch toggles; Suspend → note → Reactivate; unknown slug → "Page not found"; Pilot → pick → General | 360 + desktop | pass |

**Commands run (2026-12-22, repo root)**
- `pnpm lint`: pass
- `pnpm typecheck`: pass
- `pnpm test`: 4 files, **12/12 passed**
- `pnpm build`: pass (new routes `/platform/schools`, `/platform/schools/[slug]`, `/platform/feature-flags`)
- `pnpm e2e`: **44/44 passed** (58.9 s on the production build): slice 1 `shell.spec.ts` 28/28 (no regression) + `platform.spec.ts` 16/16
- Flake check, `pnpm --filter web exec playwright test --repeat-each=2`: **88/88 passed**
- Afterwards nothing was listening on port 3100.

**Bugs:** none found.

**Non-blocking notes:** I agree with the pwa-mobile notes above (same "Stage" accessible name on every select, the ✓ in chip names, the light switch track, RTL dates, the chip list getting long with many schools). None of them block this slice. The console toggles are not wired to the school-side menus, as agreed in scope.

**Verdict: READY FOR OWNER**

**How the owner can try it**
1. In `D:\FSS_LMS` run `pnpm install`, then `pnpm build` and `pnpm start`.
2. Open http://localhost:3000/login and click **Super admin** (in the dashed box at the bottom). No password: everything is sample data.
3. The home page shows 6 schools and 2 flags in pilot. Click **Schools**.
4. Type `grammar` in the search: one school is left. Type `zzz`: you see "No school matches", then click **Clear search**.
5. Open **Green Valley School**: it is suspended (red note). Click **Reactivate school** and the note goes away.
6. Open **City Grammar School** and switch **Fees** on.
7. Go to **Feature flags**. For `fees.online_payment`, set Stage to **Pilot**: it asks you to pick a school. Pick one, then set Stage to **General**.
8. Refresh the page: every change resets, because this is a prototype and nothing is saved.
9. On phone size: press F12 in Chrome, turn on the device toolbar and set the width to 360. The schools list shows as cards.
10. To run the automatic tests: `pnpm e2e` (about a minute).
