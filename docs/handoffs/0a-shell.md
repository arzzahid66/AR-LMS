# Handoff: Phase 0A slice 1: app shell, design system, white-label

- **Milestone:** Phase 0A (clickable prototype, mock data)
- **Branch:** feature/phase-0a-prototype
- **Feature flag:** n/a (prototype shell; module flags are mocked per tenant in `apps/web/mocks/`)
- **Goal (one line):** The owner can open the web app, pick a demo school and a role on a mock login, and see that school's own branding and the role's navigation, on a 360px phone and on desktop.
- **Scope:**
  - Monorepo skeleton: root `package.json` + `pnpm-workspace.yaml`; `apps/web` (Next.js App Router + TypeScript + Tailwind + shadcn/ui). No `apps/api` yet (that is Phase 0B).
  - Mock data in `apps/web/mocks/`, shaped like the planned API (see `docs/DB-ARCHITECTURE.md`): 2 demo schools with different name, logo (simple SVG/initials), colours, enabled modules. Placeholder names: "Al-Noor Public School" (green) and "City Grammar School" (blue). Pick the school via subdomain-like query/cookie for the prototype.
  - White-label theme: tenant branding → CSS variables. No hard-coded platform name in school-facing UI; optional "Powered by" only.
  - i18n setup (English strings now, structure ready for Urdu RTL). Shared `formatRupees(amountMinor: bigint|number)` paisa → `Rs 1,250` helper with a unit test.
  - Mock login: choose role (super admin, school admin, accountant, teacher, parent) → lands on that role's area with role-based navigation. Route groups: `app/(platform)`, `app/(admin)`, `app/(teacher)`, `app/(parent)`. Each area gets a placeholder home page ("coming in next slice") so navigation is clickable.
  - Nav hides modules that are off for the school (from mock `tenant_modules`).
  - Installable PWA manifest per school (name, colours, icon from branding); responsive at 360px.
  - Lint, typecheck, unit tests working via pnpm scripts.
- **Out of scope:** real API/auth/DB, the actual screens of later slices (super admin schools list, dashboard, students, fees, attendance, parent home), offline/service worker caching, push, deploy.
- **Status:** backend n/a · frontend ☑ · pwa-mobile ☑ · security n/a (Phase 0A) · qa ☑ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

## Backend
Skipped in Phase 0A (AGENTS.md).

## Frontend
_2026-12-22, fss-frontend_

**What was built** (all in `apps/web`, Next.js 16.5 App Router + TS 6.0 + Tailwind v4 + shadcn/ui-style components; root `package.json` + `pnpm-workspace.yaml` forward scripts to `web`):
- Mock data: `mocks/tenants.ts` (`TenantContext` = `tenant` + `branding` + `modules`, shaped like `tenants` / `tenant_branding` / `tenant_modules`). Logos: `public/mock/logos/*.svg`.
- School selection (prototype only): `proxy.ts` reads `?school=<slug>`, saves cookie `fss_school`, clears the role cookie (per-school logins, R2.1) and redirects to the same path without the query. Default school when no cookie: Al-Noor. Swap point for Phase 0B: `lib/tenant.ts#getCurrentTenant`.
- White-label: `app/layout.tsx` puts `branding.primary_color` / `primary_foreground_color` into `--primary` / `--primary-foreground` on `<html>`; title, icons, theme-color and manifest come from branding. Platform console uses neutral colours. "Powered by FSS LMS" only when `branding.show_powered_by` (Al-Noor on, City Grammar off). Platform name lives only in `lib/platform.ts`.
- i18n: `messages/en.ts` (flat keys) + `lib/i18n.ts` (`getT()`, `getLocale()`, `getDir()`; `<html lang dir>` set). Urdu = add `messages/ur.ts` with the same keys + `ur: "rtl"`.
- Money: `lib/money.ts#formatRupees(amountMinor: bigint | number)` → `Rs 1,250`, `Rs 1,250.50`, `-Rs 50`; bigint math, rejects non-integers. Tests: `lib/money.test.ts`.
- Mock login `/login`: school logo + name, one button per role (school admin, accountant, teacher, parent), plus a dashed "prototype only" card with a school switcher and the Super admin button. Server action `lib/auth-actions.ts` sets cookie `fss_role` (no password).
- Nav: `lib/nav.ts#navFor(role, enabledModules)` (tests in `lib/nav.test.ts`). The header shows school logo, name, role and Sign out. Phones get a horizontally scrollable menu row under the header; desktop (md+) gets a sidebar. Touch targets are min 44px.
- States: `app/error.tsx`, `app/not-found.tsx`, `components/page-loading.tsx` (used by each area's `loading.tsx`). Placeholder screens have no data yet, so they have no empty state.

**Routes and roles**
| URL | Route group | Roles | Notes |
|---|---|---|---|
| `/` | n/a | any | redirects to the role's home or `/login` |
| `/login` | n/a | public | mock login |
| `/platform`, `/platform/schools`, `/platform/feature-flags` | `(platform)` | super_admin | neutral theme, "Platform console" |
| `/admin`, `/admin/students`, `/admin/attendance`, `/admin/fees`, `/admin/announcements`, `/admin/settings` | `(admin)` | admin | each module item is hidden when its module is off |
| `/admin`, `/admin/fees`, `/admin/students` | `(admin)` | accountant | smaller menu in the same area |
| `/teacher`, `/teacher/attendance`, `/teacher/announcements` | `(teacher)` | teacher | |
| `/parent`, `/parent/attendance`, `/parent/fees`, `/parent/announcements` | `(parent)` | parent | |
| `/manifest/<slug>` | n/a | public | per-school web manifest |

Module flags (mock `tenant_modules`): Al-Noor = students, attendance, fees on; announcements **off**. City Grammar = students, attendance, announcements on; fees **off**. A wrong role for an area redirects to `/login` (307). A menu section that is off for the school, or not in the role's menu, shows "Page not found". The status is 200, not 404, because the area `loading.tsx` streams first. This is UI only; the API enforces flags from Phase 0B.

**How to open locally**
- `pnpm install` then `pnpm dev`, and open http://localhost:3000/login
- Switch school: http://localhost:3000/login?school=al-noor or http://localhost:3000/login?school=city-grammar (or use the switcher on the login page). Switching school signs you out.
- Test login: no seed users; pick a role button on `/login`.
- Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` (all pass, 2026-12-22).

**What fss-pwa-mobile should check**
- 360x800: `/login` for both schools, the header with long school name (truncation), the menu row scrolling for admin (6 items), teacher and parent homes.
- Contrast: white text on `#15803d` (green) and `#1d4ed8` (blue) in the header and active nav pill.
- Manifest/install: `/manifest/al-noor`, `/manifest/city-grammar`. Icons are SVG only (`sizes: "any"`); please decide whether PNG 192/512 + maskable icons are needed for Android install/splash. `start_url` is `/?school=<slug>` so an installed app opens its own school.
- RTL readiness: menu uses logical `border-e`; check nothing else assumes LTR.
- Possible phone improvement (not done, your call): bottom tab bar for teacher/parent instead of the top scroll row.

### Fix 2026-12-22 (send back from pwa-mobile)
Bug: on `/login` in the production build, Next prefetched the school-switcher links (`/login?school=...`). Each prefetch went through `proxy.ts`, which set `fss_school` and cleared `fss_role`, so the school changed without the user doing anything.
- `app/login/page.tsx`: the switcher `<Link>`s now have `prefetch={false}`. This is the real fix.
- `proxy.ts`: skips cookie changes on browser prefetches (`Purpose: prefetch`, `Sec-Purpose: prefetch`). Next 16 removes its own router headers (`RSC`, `Next-Router-Prefetch`) and `_rsc` before `proxy` runs, so `proxy` cannot see a Next router prefetch (tested; `next/dist/server/web/adapter.js` strips `FLIGHT_HEADERS`). So I did not add the `next-router-prefetch` check, and I documented why in a comment. Rule for later: never prefetch a link that carries `?school=`.
- Checked on the production build (`next start -p 3100`, stopped by PID):
  - The flight data has `"prefetch":false` for the switcher links.
  - Al-Noor: `/login?school=al-noor`, load `/login`, browser-prefetch `?school=city-grammar` (cookie stays `al-noor`), sign in as admin → header shows **Al-Noor Public School**. Clicking the switcher still switches and signs out.
  - City Grammar: the same steps the other way round → header shows **City Grammar School**.
  - The test used curl, not a real browser, so a real Next prefetch did not run. Please recheck in a browser.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (9/9), `pnpm build`: all pass.
- I did not touch the files pwa-mobile edited.

### Fix 2 2026-12-22 (send back from pwa-mobile recheck)
Bug: clicking a school in the switcher changed the cookie but still showed the old school. `<Link prefetch={false}>` navigates on the client, and the router kept the old `/login` page after the proxy redirect.
- `app/login/page.tsx`: switcher items are now plain `<a href="/login?school=...">`, so the browser does a full page load. They are no longer Next Links, so Next never prefetches them. The unused `Link` import is removed.
- `proxy.ts`: the `Purpose` / `Sec-Purpose` prefetch guard is kept. The comment now says links that carry `?school=` must be plain `<a>`.
- Checked on the production build (`next start -p 3100`, stopped by PID; curl full page loads with a cookie jar):
  - Al-Noor → City Grammar → Al-Noor → City Grammar: each load shows the new school's name, `--primary` colour, `manifest/<slug>` and current marker straight away.
  - Signing in as admin shows the matching school in the header in both directions.
  - A `Sec-Purpose: prefetch` request does not change the cookie.
  - The flight data no longer has a Link `prefetch` prop for the switcher.
  - Not checked in a real browser (no Playwright available to me); please recheck the click flow.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (9/9), `pnpm build`: all pass.

## PWA / Mobile
_2026-12-22, fss-pwa-mobile_

**How checked:** `pnpm build` + `next start -p 3100` (production build), Playwright (Chromium) at 360x800, 390x844, 768x1024, 1280x800; DOM checks for horizontal overflow and targets < 44px. Server stopped afterwards.

**Screens x sizes**
| Screen | School | Sizes | Result |
|---|---|---|---|
| `/login` | al-noor, city-grammar | 360, 1280 | OK, no overflow, all targets ≥ 44px |
| `/admin` (6-item menu), `/admin/settings` | al-noor | 360, 768, 1280 | OK after fixes 1-2 |
| `/admin` (5 items) | city-grammar | 360 | OK, row scrolls, "Powered by" hidden as configured |
| `/admin` accountant | al-noor | 360 | OK (3 items, no scroll) |
| `/teacher` | city-grammar | 360 | OK (3 items fit) |
| `/parent` | al-noor (390), city-grammar (360) | 360, 390 | OK |
| `/platform` | n/a | 360 | OK after fix 4 |
| Header with a 60-char school name | al-noor | 360 | truncates with ellipsis, Sign out stays visible |
| RTL (`dir="rtl"` forced) | al-noor | 360 | header, logo, menu row and cards mirror correctly; no overflow; no physical `ml/mr/pl/pr/left/right` classes in `apps/web` |

Screenshots: `docs/handoffs/screenshots/0a-shell/` (`before-*` = before fixes; `icon-*` = generated app icons).

**Contrast** (white text): on `#15803d` = **5.0:1**, on `#1d4ed8` = **6.7:1**. Both pass WCAG AA for normal text (header, active pill, buttons). Muted text `#525252` on white ≈ 7.8:1.

**Fixed (layout/PWA only)**
1. `components/app-shell.tsx`: header Sign out button was 36px tall (`size="sm"`); now default size (44px).
2. `components/nav-links.tsx`: phone menu row now scrolls the current page's pill into view (before, on `/admin/settings` at 360 the active "Settings" pill was off-screen).
3. Icons for install: new route `app/manifest/[school]/icon/[size]/route.tsx` (`next/og` `ImageResponse`, sizes 180/192/512 only, else 404) draws a full-bleed PNG in the school colour with initials inside the maskable safe zone. Manifest (`app/manifest/[school]/route.ts`) now lists SVG `any` + PNG 192 `any` + PNG 512 `any` + PNG 512 `maskable`. `app/layout.tsx` uses the PNG 180 as `apple-touch-icon` (iOS ignores SVG). Phase 0B: generate these from the school's uploaded logo (R5.5 image variants).
4. `app/(platform)/layout.tsx`: the console inherited the current school's manifest, icons and green/blue theme colour (it could be installed as "Al-Noor"). Now no manifest/icons/apple-web-app and neutral `#171717` theme colour.

Checks after fixes: `pnpm lint` pass, `pnpm typecheck` pass, `pnpm test` 9/9 pass, `pnpm build` pass.

**Sent back to fss-frontend**
1. **BUG (blocks demo): visiting `/login` switches the school.** In the production build, Next prefetches the "switch school" `<Link href="/login?school=...">` links. The prefetch request goes through `proxy.ts`, which sets `fss_school` to that school and deletes `fss_role`. Result: open `/login?school=al-noor`, page shows Al-Noor, click "School admin" → you land in **City Grammar** (cookie = last prefetched link). Reproduce: `curl -sI -H "Next-Router-Prefetch: 1" -H "RSC: 1" "http://localhost:3100/login?school=city-grammar"` returns `set-cookie: fss_school=city-grammar` + role delete. Not visible in `pnpm dev` (no prefetch in dev). Fix suggestion: `prefetch={false}` on the switcher links in `app/login/page.tsx`, and make `proxy.ts` ignore prefetch requests (`next-router-prefetch` header) so no future link can do this. QA should run against `pnpm build && pnpm start`, not dev.

**Notes for later (not blocking)**
- Bottom tab bar: not added. Teacher/parent menus (3 items) fit the top row at 360 without scrolling, and the attendance screen (next slices) needs a sticky bottom "Save" bar that would clash with a tab bar. Revisit with the real teacher/parent screens.
- Install also needs HTTPS (fine on Vercel/server) and, for the full Chrome install prompt and offline message, the Serwist service worker (out of scope here). The manifest itself is complete.
- Unbranded `/favicon.ico` 404 on the platform console (browser default request); harmless.
- The headless desktop Chromium shows a scrollbar under the phone menu row; real Android/iOS use overlay scrollbars, so left as is.

**Verdict: SEND BACK** to fss-frontend for item 1 only. After the fix, re-run fss-pwa-mobile (quick re-check of login → role for both schools on the production build).

### Recheck 2026-12-22 (after frontend "Fix 2026-12-22")
Production build (`next start -p 3100`, stopped by PID), Playwright Chromium at 360x800, waited 3 s on `/login` each time so prefetches could run.

- **Prefetch bug: fixed.** `/login?school=al-noor` → wait → admin: header **Al-Noor Public School**; sign out → wait → teacher: **Al-Noor**. Same for `city-grammar` (admin and teacher): header **City Grammar School**. Cookie never changed while sitting on `/login`. Screenshots: `recheck-360-admin-al-noor.png`, `recheck-360-teacher-city-grammar.png`.
- **Earlier pwa-mobile fixes: still in place.** Sign out 44px; active "Settings" pill scrolled into view at 360; manifest icons SVG any + PNG 192/512 any + 512 maskable, `/icon/512` returns 200 image/png; apple-touch-icon = PNG 180; platform layout still has `manifest: null` + neutral theme colour; no horizontal overflow.
- **NEW BUG: the explicit school switch shows the wrong school.** On `/login` (Al-Noor shown, `fss_school=al-noor`), click "City Grammar School" in the switcher. The cookie becomes `city-grammar` and the role is cleared, but the screen **stays on Al-Noor** (logo, name, green, manifest, `aria-current` on Al-Noor), even after waiting. Clicking "School admin" from that screen lands in **City Grammar**. Reproduced both ways (al-noor → city-grammar and city-grammar → al-noor). Likely cause: with `prefetch={false}` the `<Link>` makes a client-side navigation; the proxy 307s back to the same `/login` URL and the router keeps the old tree. The root layout (theme, manifest, title) also has to change, so a client navigation is the wrong tool here.
  - Suggested fix (fss-frontend): make the switcher a full page load, e.g. a plain `<a href="/login?school=...">` instead of `next/link` (this also removes prefetch entirely). Then recheck that the logo/name/colour switch right away.

**Verdict: SEND BACK** to fss-frontend for the switcher stale-screen bug above. Everything else passes; after the fix only a quick re-run of the switcher + sign-in check is needed.

### Recheck 2 2026-12-22 (after frontend "Fix 2")
Production build (`next start -p 3100`, stopped by PID), Playwright Chromium 360x800.
- **Prefetch case:** `/login?school=al-noor`, waited 3 s: still Al-Noor, cookie `al-noor`. Also waited 3 s on `/login` after every sign-out: cookie never changed.
- **Switcher (now plain `<a>`, full page load):** Al-Noor → City Grammar: name, `#1d4ed8` buttons, `theme-color #1d4ed8`, manifest `/manifest/city-grammar`, current-item marker all switch right away. City Grammar → Al-Noor: same, `#15803d`, `/manifest/al-noor`.
- **Sign-in after switch:** City Grammar admin and teacher → header "City Grammar School"; Al-Noor admin and teacher → header "Al-Noor Public School".
- Login page at 360: no horizontal overflow, all targets ≥ 44px.
- Screenshots: `recheck2-360-switch-to-city-grammar.png`, `recheck2-360-switch-to-al-noor.png`, `recheck2-360-teacher-al-noor.png`.

**Verdict: PASS.** Notes for later slices (bottom tab bar, service worker, logo-based icons in 0B) stay as listed above.

## QA
_2026-12-22, fss-qa_

**Setup added (tests only)**
- `apps/web/playwright.config.ts`: `@playwright/test` 1.66.1, Chromium. The web server is the **production build**: `pnpm build && pnpm start -p 3100` (never reuses a running server; Playwright stops it after the run). Projects: `mobile-360` (360x800, all tests) and `desktop` (1280x800, tests tagged `@desktop`).
- `apps/web/e2e/shell.spec.ts`: one spec file, 18 tests (28 runs over both projects).
- Scripts: `pnpm e2e` at the root → `playwright test` in `apps/web`. `test-results/` and `playwright-report/` were already in `.gitignore` (checked with `git status --ignored`).
- One-time on a new machine: `pnpm --filter web exec playwright install chromium`.

**What the spec covers**
| Case | Result |
|---|---|
| Signed out: `/`, `/admin`, `/teacher`, `/parent`, `/platform` → `/login` (360 + desktop) | pass |
| Sign in as admin, accountant, teacher, parent for both schools: right URL, school name and role in the header, menu exactly matches mock modules (Al-Noor no Announcements, City Grammar no Fees, accountant 3/2 items) (360 + desktop) | pass (8 x 2) |
| Super admin → `/platform`, header "Platform console", no school name, 3 items | pass |
| Off module by URL: City Grammar admin `/admin/fees` → "Page not found" | pass |
| Wrong role: teacher → `/admin`, `/parent`, `/platform` all go to `/login`; accountant `/admin/settings` → "Page not found" | pass |
| Switcher Al-Noor → City Grammar shows the new name and current marker at once; admin lands in City Grammar; sign out, switch back, teacher lands in Al-Noor (360 + desktop) | pass |
| `?school=` while signed in signs the user out (`/admin?school=city-grammar` → `/login`, City Grammar) | pass |
| Prefetch regression: wait on `/login` (network idle + 2 s) for each school: `fss_school` cookie unchanged, admin lands in the same school | pass |
| `/manifest/al-noor`, `/manifest/city-grammar`: 200, `application/manifest+json`, right `name` and `start_url`; `/manifest/no-such-school` → 404 | pass |
| No horizontal scroll at 360: `/login` both schools, `/admin` both, `/admin/settings`, `/parent`, `/teacher`, `/platform` | pass |

**Commands run (2026-12-22, from the repo root)**
- `pnpm lint`: pass (no output from eslint; also re-run with the Playwright report folders present: pass)
- `pnpm typecheck`: pass (includes the e2e files)
- `pnpm test`: 3 files, **9/9 passed** (vitest does not pick up `*.spec.ts`)
- `pnpm build`: pass (13 routes + proxy)
- `pnpm e2e`: **28/28 passed** (41.8 s, includes the production build)
- Flake check: `pnpm --filter web exec playwright test --repeat-each=3`: **84/84 passed**
- After each run, nothing is listening on port 3100.

Note: my first run had 2 failures from a race in **my test** (it opened the next URL before the sign-in cookie was set). I fixed the test helper to wait for the app header. That was not an app bug.

**Bugs:** none found in this slice.

**Not covered here (not in this slice):** fees, attendance, branches, real auth/session expiry, two schools with the same student names (no student data yet), Urdu text (no `ur` strings yet). The long school name at 360 was checked by pwa-mobile. These come with the slices that add them.

**Verdict: READY FOR OWNER**

**How the owner can try it**
1. In `D:\FSS_LMS` run `pnpm install`, then `pnpm build` and `pnpm start`.
2. Open http://localhost:3000/login. No passwords: these are sample schools from `apps/web/mocks/tenants.ts`.
3. You see **Al-Noor Public School** (green). Click **School admin**: the menu has Fees but no Announcements. Click **Sign out**.
4. Under "Demo: switch school", click **City Grammar School**: the page turns blue right away. Click **School admin**: the menu has Announcements but no Fees.
5. Try **Accountant**, **Teacher**, **Parent** and **Super admin** too (Super admin opens the grey "Platform console").
6. On your phone size: in Chrome press F12, turn on the device toolbar, set width 360.
7. To run the automatic tests yourself: `pnpm e2e` (takes about a minute).
