# Handoff: M1 slice 4: Super Admin console wired to the platform API

- **Milestone:** M1
- **Branch:** feature/m1-auth (M1 branch; slices are commits)
- **Feature flag:** none (platform core)
- **Goal (one line):** we log in to the Super Admin console with password + TOTP and really create a school, assign plans/modules, run a flag pilot → all, and suspend/reactivate, with the audit log visible
- **Status:** backend n/a (API done in `m1-platform-api`) · frontend ☐ · pwa-mobile ☐ · security ☐ · qa ☐ · owner ☐

**Keep it short (later agents read this file):** ≤ 40 lines per section; verdict first; bullets; file paths not snippets; command + pass/fail counts. Testing per RULES R10.3/R10.4: frontend and pwa-mobile run only the specs for screens they changed; QA runs the full suite once.

## Scope (lead, 2026-12-23)
Refs: RULES R9 (1–6, 10), R5 (no school branding here; platform UI may use our own neutral look), `docs/handoffs/m1-platform-api.md` (Backend "What fss-frontend needs" + Security), prototype screens `apps/web/app/(platform)/` (0A, mock data), client `packages/api-client/src/schema-platform.d.ts`.
1. **Wire the existing 0A screens to the platform API** (keep the approved look; replace mocks in API mode, keep mock mode working like the school side does): summary, schools list (search, status filter, paging), school detail (branding, modules + limits, plan, suspend/reactivate with reason), feature flags (stage + pilot schools), **new**: create-school form (slug, host, name, branding, plan, first admin) that shows the temporary password once with a copy button; plans list/edit; audit log page (filter by school/action, paged).
2. **Platform login:** separate `/platform/login` 2-step form (email + password → 6-digit code), autocomplete `one-time-code`; logout. Platform token in its **own httpOnly cookie** (different name from school cookies, Path=/platform, SameSite=Strict, Secure except local); server-side calls only (`PLATFORM_API_URL`), never exposed to browser JS. 30-min session → back to login with a clear message.
3. **Never reachable from a school's portal (R9):** in API mode `/platform/**` is served only on the platform host (`PLATFORM_HOST`, dev e.g. `platform.localhost`) and 404 on any school host; school pages 404 on the platform host. School cookies never sent to/accepted by platform pages and vice versa.
4. States: loading, empty, error (incl. platform API down), 403/401 → login; all strings via i18n; works at 360px (console is desktop-first but must be usable on a phone).
- **Out of scope:** billing, impersonation, announcements, file uploads (logo stays a URL), super-admin management UI (CLI only).

## Frontend
**Verdict: DONE, ready for pwa-mobile then security.** lint clean, typecheck clean, unit 85/85, mock e2e `e2e/platform.spec.ts` + `e2e/shell.spec.ts` 44/44, API e2e `02-platform-ui.spec.ts` 15 passed + 1 skipped (platform-down needs `PLATFORM_DOWN=1` with the service stopped; not run, I did not stop your stack), `auth-isolation-api.spec.ts` 7/7. Nothing committed.

**Routes (super admin only; API mode on `PLATFORM_HOST`)**: `/platform/login` (2 steps), `/platform` (totals by status, flags), `/platform/schools` (search, status filter, 20 per page, in URL), `/platform/schools/new` (create; temp password shown once + Copy), `/platform/schools/<school-id>` (suspend/reactivate with reason, plan, module switches, branding edit, link to its audit log), `/platform/feature-flags` (create, stage, pilot schools; saved on each change), `/platform/plans` (list, create, edit), `/platform/audit` (school + action filter, 25 per page). Mock mode keeps the 0A prototype screens unchanged (plans/audit/new menu items are API-mode only).
- Wiring: server actions + `lib/platform/*` (`api.ts` server-only client with `PLATFORM_API_URL`, `cookies.ts`, `host.ts`, `schemas.ts` zod = API rules, `actions.ts`); `createPlatformClient` added to `packages/api-client/src/index.ts` (types from `schema-platform.d.ts`). Console pages moved to route group `app/(platform)/platform/(console)/` (URLs unchanged); login sits outside it.
- Session: cookie `fss_platform_at` (httpOnly, SameSite=Strict, Path=/platform, Secure unless `FSS_ENV=local`); the 5-min 2FA challenge is `fss_platform_ch` (same attributes), not in the form or JS. No refresh: 30 min later the API 401s and the admin lands on login with "Your session ended".
- R9 isolation: `proxy.ts` (API mode) serves `/platform/**` only when the `Host` header equals `PLATFORM_HOST`; every other host gets a 404 and the platform host serves nothing else (`/` redirects to `/platform`). `PLATFORM_HOST` unset = console off. Root layout skips the school lookup on the platform host (no school theme/manifest); `(platform)/layout.tsx` re-checks the host. X-Forwarded-Host is never trusted.

**Run it locally** (stack up, seeded; env vars only in the shell, no .env files)
- `cd apps/web && PLATFORM_API_URL=http://127.0.0.1:8001 PLATFORM_HOST=platform.localhost FSS_ENV=local API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 pnpm dev`
- Open `http://platform.localhost:3000/platform` (Chrome/Edge resolve `*.localhost`; no hosts-file edit). Log in `super@fss.localhost` / `fss-dev-super-2026`, code: `cd apps/api && uv run python -m scripts.platform_admin totp super@fss.localhost` (or add the fixed secret to an authenticator).
- School portal in the same server: `http://localhost:3000/login?school=al-noor`; `/platform` there is a 404.
- API e2e: `pnpm --filter web e2e:api e2e-api/02-platform-ui.spec.ts` (config now sets `PLATFORM_HOST=platform.localhost`, `PLATFORM_API_URL`); creates one school/plan/flag per run (no delete API). Each TOTP code works once: do not run two platform specs within the same 30 s.

**fss-pwa-mobile should check (360px)**: login + code step (autofill `one-time-code`, numeric keypad), create-school form and the temp-password card (Copy button, long password wraps), school cards on the list (table only from lg), module switches and flag stage select / pilot chips (44px targets), suspend reason textarea, plans grid, audit cards, no horizontal scroll (spec asserts it on every console page), console has no manifest/install.

**fss-security should check**: cookie attributes and that tokens never reach browser JS (spec covers); host gating in `proxy.ts` (try spoofed `X-Forwarded-Host`, `Host` with port/case/trailing dot, `/platform` on school hosts and school pages on the platform host); server actions re-validate input and use only ids matched by uuid regex; action error text shows the API `detail` verbatim for 409/422 (English only); temp password only in the action result (React state), never logged/stored/cookie; open redirect: none (fixed targets); CSRF = SameSite=Strict + Next's Origin check; no CORS needed (server-side calls only).

**Known gaps**: platform-API-down e2e not run (skipped unless `PLATFORM_DOWN=1`); flag pilot chips list at most 100 schools and school lists in selects are capped at 100; no logo upload (URL field only, create form has none); platform plan edits do not touch schools already on a plan (API rule, stated in the UI); stage-change reason box not in UI (API field is optional); audit shows who/what/reason/ip but not before/after diff; locked-account message depends on API 429; `.next` stale types make a bare `pnpm typecheck` fail until one build has run after the route move.

## PWA / Mobile
**Verdict: PASS.** No CSS or config changes needed; nothing sent back. Nothing committed.
- Added `apps/web/e2e-api/03-platform-mobile.spec.ts` (one login, TOTP computed from the seed secret). Run: `pnpm exec playwright test -c playwright.api.config.ts e2e-api/03-platform-mobile.spec.ts` from `apps/web` with the dev env sourced. Result: 1 passed.
- Sizes: 360x800, 390x844, 768x1024, 1280x800. Pages: `/platform`, schools list, new school, school detail, plans, feature flags, audit. No horizontal scroll on any page at any size.
- RTL (`dir=rtl`) at 360 on the schools list: no overflow.
- Touch targets at 360 (login, code step, all 7 console pages): the spec found no link, button, input, select or switch under 44px (a label counts as the target). It was not tested against a deliberately small control.
- Code step: `autocomplete=one-time-code` (frontend spec) and `inputmode=numeric` confirmed.
- Console pages have no `<link rel=manifest>`, so the console is not installable and shows no school branding. This is intended by R9.
- Not covered: Lighthouse scores, a long temp-password wrap on a real phone, and the platform-API-down page (skipped by the frontend spec). No screenshots were taken because there was no layout problem.

## Security
**Verdict: BLOCK (1 high) -> fss-frontend.** Everything else checked passes; re-check is only H1 (+ M1 if done together).

- **H1 (high, R9) Platform server actions run on any school host.** `apps/web/lib/platform/actions.ts` (all exports, e.g. `platformLogin` :58, `platformTotp` :79, `createSchool` :131) never check the host; `proxy.ts:20-22` only gates by *path*, and server actions are a POST to any page path with a `Next-Action` header (Next forwards an unknown id to the worker that owns it). Proven against a prod build (`next start`, PLATFORM_HOST=platform.localhost): `POST /admin` with `Host: localhost` and `POST /login` with `Host: al-noor.localhost`, `Next-Action: <platformLogin id>` -> 200 `text/x-component`, the action ran (same response as on the platform host). Action ids can be read from `/_next/static/chunks/*.js`, which every host serves (matcher excludes `_next/`). Attack: from any school's domain someone can try super admin passwords and TOTP codes. With stolen credentials they can run the whole console (they read `Set-Cookie: fss_platform_at` from the raw response and send it back as a `Cookie` header) and get past any IP or edge restriction put on PLATFORM_HOST. They can also lock super admin accounts on purpose (per-account lockout). Fix: add a `requirePlatformHost()` at the top of every exported platform action, in place of or next to `requireApiMode()`. It uses `isPlatformRequest()` from `lib/platform/request.ts` and calls `notFound()` (or throws) when it fails. Add an API e2e: POST a platform action id on a school host and expect no API call / 404. Also stop importing `platformLogout` in the shared `components/app-shell.tsx:8`. Pass the sign-out action in as a prop from `(console)/layout.tsx`, so school page workers no longer bundle the platform actions module (defence in depth; the host check is still required).
- **M1 (medium) The reverse direction.** School actions (`login`, `forgotPassword`, `signOut`, ...) can be POSTed on the platform host. In dev the school comes from the `fss_school` cookie, so a school login can run on the platform origin. Fix in the same change: school actions refuse when `isPlatformRequest()` is true (fss-frontend).
- **L1 (low)** `setFlagStage`/`setFlagPilot` (`actions.ts:278,296`) check `key` only by length. Use `FLAG_KEY_RE` like `flagSchema` does. openapi-fetch encodes path params, so this is hygiene, not an exploit.
- **L2 (low)** `failure()` shows the API `detail` text verbatim (super admins only, 409/422). Acceptable. Keep the API details free of internals (fss-backend, no action now).
- **L3 (deploy note)** Gating trusts the `Host` header. The production edge must pass the real Host through and must never route an unknown or wildcard host to the platform. The API's `PLATFORM_HOST` (it rejects that host as a school host, `schools.py:235`) must equal the web's `PLATFORM_HOST`. `/` on the platform host redirects to an absolute URL built from `request.url`; a relative redirect is safer behind a proxy.

**Passed (evidence):**
- Host gating by path, probed live: school host `/platform`, `/PLATFORM/login`, `/platform%2Flogin` and `X-Forwarded-Host: platform.localhost` all -> 404. `//platform/login` and a trailing slash -> 308 then 404. `Host: PLATFORM.LOCALHOST.:port` -> 200 (correct normalisation). `evil.platform.localhost` -> 404. On the platform host, `/login`, `/admin`, `/manifest/x` and `/auth/refresh` -> 404. `(platform)/layout.tsx` re-checks the host. PLATFORM_HOST unset -> console off.
- Cookies: `fss_platform_at` / `fss_platform_ch` are httpOnly, SameSite=Strict, Path=/platform, Secure unless FSS_ENV=local, host-only (no Domain), names differ from school cookies. The TOTP step clears the challenge before setting the access cookie.
- No secrets in the client bundle: grep of `.next/static` for `PLATFORM_API_URL`, `:8001`, `fss_platform_at` and `challenge_token` finds 0 hits. `api.ts` is `server-only`; tokens never go into props, forms or JS.
- The temp password lives only in the action result (response `Cache-Control: no-store`, React state). It is not logged, not in storage, not in a cookie, and has no `console.*` call.
- Inputs: ids are checked with `UUID_RE`, module keys are allow-listed, zod runs again on the server, and audit/schools query params are sanitised. No `dangerouslySetInnerHTML`, no open redirect (fixed targets only). CSRF: SameSite=Strict + Next's Origin check.
- Deps: no package.json/lockfile change, so I did not run `pnpm audit`. `.env` and `.env.*` are git-ignored.

## Frontend (fix after security, 2026-12-23)
**Verdict: H1, M1, L1, L3 fixed; ready for security re-check.**
- H1: every exported action in `lib/platform/actions.ts` starts with `requirePlatformHost()` (uses `isPlatformRequest()`, `notFound()` on a non-platform host). `components/app-shell.tsx` no longer imports `platformLogout`; `(console)/layout.tsx` passes it as `signOutAction`. School pages no longer bundle the platform actions (POST with the id on a school host -> 409 "Server Action unavailable").
- M1: `lib/auth/actions.ts` (`requireApiMode` is now async and also refuses on the platform host) and `signOut` in `lib/auth-actions.ts` redirect to /login when `isPlatformRequest()`.
- L1: `setFlagStage`/`setFlagPilot` check `FLAG_KEY_RE`. L3: `/` on the platform host is a relative 307 to `/platform` (proxy.ts).
- New `e2e-api/04-host-actions-api.spec.ts`: platform action id (read from built chunks) POSTed on localhost, al-noor.localhost, /admin -> refused (404/409, no effect), control on platform host runs; school `login` id on the platform host -> guard redirect (200), on a school host it runs (500 on junk args).
- Results: lint and typecheck clean; unit tests pass; API e2e 04 + 02 + 03 + auth-isolation = 25 passed, 1 skipped (existing), 0 failed.
- Note: the host guard inside platform actions is not reachable by a POST on a school host any more (action not bundled there); it stays as defence in depth.

## Security re-check (2026-12-23)
**Verdict: PASS for H1 (no open critical/high). Two low items left for fss-frontend; they do not block.**
- **H1 fixed.** Fresh `next build` + `next start :3333` (PLATFORM_HOST=platform.localhost, both API URLs pointed at a logging stub). I POSTed all 15 platform action ids on localhost / al-noor / city-grammar to 12 paths each (incl. `/platform/*`, `/manifest/*`, `/mock/*`, `/_next/*`, `/__not_found`), and also tried `..` / `%2f` / case-change paths and the `x-middleware-subrequest` header. Result: 540 + 36 requests, all 409/405/308, 0 stub calls, no Set-Cookie. The server-reference manifest lists the platform actions only in `(platform)` workers, and `app-shell.tsx` gets `signOutAction` as a prop. If Next forwards an action, it goes to its own bind host (`fetchHostname`), never PLATFORM_HOST, so `requirePlatformHost()` still holds. Control: on the platform host, `setFlagStage` runs (200).
- **L1 fixed** (`actions.ts:284,302` use `FLAG_KEY_RE`).
- **M1 only partly fixed (now low).** A school action id POSTed on the platform host to a `/platform/*` page that does not bundle it gets forwarded by Next to `http://localhost:<port>/login`, with the Host rewritten to the server's own host. `requireApiMode()` then sees a non-platform host and the action runs. Proof: `login` on `platform.localhost/platform/login` returns its zod field errors (the guard would have redirected first). `junk` args give the same 500 as on a school host. Impact is low: the attacker runs it with their own cookies, the same as POSTing on the school host, and Next's Origin check blocks cross-site use. Fix (fss-frontend): `requireApiMode()` and `signOut` also refuse when the `x-action-forwarded` header is set. The e2e `04` "school action is refused on the platform host" is a false positive: it accepts a 200 whose body is `E{digest}`, which means the action ran. Assert `x-action-redirect: /login` instead.
- **L3 regression (low, availability).** `proxy.ts:19`: a relative `Location` throws `TypeError: Invalid URL '/platform'`, so `GET /` on the platform host now returns **500** (I reproduced it 3 times). Use `NextResponse.redirect(new URL("/platform", request.url))` again, or build the URL from PLATFORM_HOST.
- Servers and stubs I started were stopped by PID; the ports are free.

## Frontend (fix 2, 2026-12-23)
**Verdict: L3 and M1 fixed.**
- L3: `apps/web/proxy.ts` redirects `/` on the platform host with an absolute URL (request scheme + Host that already matched PLATFORM_HOST). It no longer 500s.
- M1: new `isForwardedAction()` in `lib/platform/request.ts` (checks `x-action-forwarded`). `requireApiMode()` (`lib/auth/actions.ts`) and `signOut` (`lib/auth-actions.ts`) redirect to /login when it is set.
- Spec `e2e-api/04-host-actions-api.spec.ts`: the school action is posted to `/platform/login`, `/platform/schools` and `/platform`. Each must return `x-action-redirect: /login;push` and no `E{digest}` body. A new test checks `GET /` on the platform host returns 307 to /platform.
- Results: lint, typecheck and vitest pass. Spec 04: 3/3 pass.

## QA
**Verdict: READY FOR OWNER.** No application bugs found. Nothing committed.
- `make test`: API 131 passed; web unit 85/85 passed. `make lint`: clean (exit 0). `make e2e` (mock): 89 passed.
- `pnpm e2e:api`, whole suite (00-05 + auth + isolation + shell), after resetting dev state: **62 passed, 3 skipped** (lockout test, platform-API-down, API-down; all opt-in), 0 failed.
- New `e2e-api/05-owner-flow-api.spec.ts` (9 tests, owner story): platform login in 2 steps; 2 plans; create school (temp password once); school admin signs in on its own portal and is blocked until the password is changed (old one then refused); switch plan changes modules, a module switch overrides; flag in pilot for that school only (al-noor/city-grammar do not get it); suspend refuses school sign-in (API 403, portal shows "School portal paused"), reactivate restores it; audit log shows create/suspend/reactivate with reason and the flag, no passwords; platform `/` -> 307 `/platform`, `/platform` on a school host -> 404.
- Spec fixes (tests only): 02 and 03 now wait for a fresh 30 s TOTP step before the code. Without it the first full run failed: 02 login got the same step as spec 01 ("already used").
- Bugs: none in app code. Test-hygiene notes for the lead:
  - (low) Once, one run of 05 failed at the first step (the code field did not appear after Continue); the immediate re-run and the full run passed. Cause not found (not a lockout; failed_login_count 0). Watch for it.
  - (low) The e2e-api suite is not re-runnable back to back: it locks `city-grammar/principal` and changes dev passwords (429 / first-login failures). Reset between runs; `alembic downgrade 0003` would also drop the platform tables, so I used a targeted SQL reset instead (truncate users/tokens/roles links, delete test schools, plans, flags, then `make seed`).
  - Audit log text does not print action codes the way my console print expected; assertions on `school.create/suspend/reactivate` pass.
- Cleanup: test schools, plans, flags removed; users re-seeded (`teacher` must change password again). Remaining: al-noor, city-grammar, flags attendance_qr (off) and dashboard_v2 (pilot), 0 plans. Super admin untouched. My servers were stopped.

**Owner: kaise try karein (Roman Urdu)**
1. Stack chalayen (`make dev`), phir: `cd apps/web && PLATFORM_API_URL=http://127.0.0.1:8001 PLATFORM_HOST=platform.localhost FSS_ENV=local API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 pnpm dev` (dev env vars shell mein).
2. Browser mein `http://platform.localhost:3000/platform` kholein. Login: `super@fss.localhost` / `fss-dev-super-2026`.
3. 6-digit code: `cd apps/api && uv run python -m scripts.platform_admin totp super@fss.localhost` (har code sirf ek baar chalta hai, agla 30 second baad).
4. Schools -> New school banayein (temp password sirf ek baar dikhega, Copy karein). School ka admin `http://localhost:3000/login?school=<slug>` par `admin` + temp password se login kare, password badalna parega.
5. School detail: plan, module switches, Suspend/Reactivate. Feature flags: pilot chunein. Audit log mein har kaam dikhega. `/platform` school wale host par 404 hai.
