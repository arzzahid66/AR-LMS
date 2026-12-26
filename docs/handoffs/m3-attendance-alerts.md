# Handoff: M3 attendance alerts to parents (Web Push)

- **Milestone:** M3 (attendance + parent alerts)
- **Branch:** feature/m3-attendance-alerts (on feature/m5-parent-views), worktree `.claude/worktrees/m5-parent`
- **Feature flag:** new `attendance_alerts` (starts off for all schools); also needs `parent_portal` and module `attendance`
- **Goal (one line):** the teacher saves attendance and, after the undo window, the parent's phone shows the child's status.
- **Status:** backend ☑ · security ☑ · frontend ☑ · pwa-mobile ☑ · qa ☑ (READY FOR OWNER, real phone check owed) · owner ☐

## Scope (lead, 2026-12-26; RULES attendance section, docs/ATTENDANCE.md 4a)
**When a student sheet is saved (teacher or office), for today only (Asia/Karachi):**
1. Every linked guardian with an active login gets one alert per child per day: present ("reached school, attendance marked"), late, half day, or absent. On leave: no alert.
2. Alerts are queued in the same transaction as the attendance rows and sent after the undo window (per school, default 5 minutes). A change inside the window sends only the last status. A change after sending sends one "correction" with the new status; saving the same status again sends nothing. Changed to leave or cleared after sending: a correction too.
3. Saving attendance must never fail or get slower because push is down: the API only writes rows, the worker sends.
4. At send time the worker checks again: flag, modules, school active, login active, guardian still linked, not muted. A queue older than the same day is dropped as expired, never sent late (worker down overnight).
5. A temporary push failure is retried with growing waits a few times the same day; 404/410 removes the subscription. Two workers never send one alert twice.

**Parent:** a card on More (and once on Home) to turn on alerts on this phone, with plain texts for: blocked in the browser, not supported, iPhone needs "Add to Home Screen" first; a switch to mute present alerts (late, half day and absent cannot be muted: RULES). Several phones per parent. Tapping an alert opens that child's attendance page. Signing out stops alerts on that phone; the next person signing in on it never gets the former parent's alerts.
**Office (`attendance.view`, own branches):** for a day: how many alerts are waiting, sent, failed, and parents not reachable (no login / no phone turned on), and a list of the children behind failed and not reachable. **School settings right:** undo window 0-30 minutes.

**Rules**
- Web Push with VAPID by the current docs of the chosen library; a private key only in the environment, never in the database, logs or browser. One platform key pair is fine.
- The push address comes from the browser, so the server must only ever call known push services over https (allow-list of hosts, no redirects, short time limit): no SSRF.
- Text on the lock screen: child's first name, status, school name and icon (school brand, not ours). No fees, phone numbers, class or reasons. Endpoints and keys are never returned by the API or logged.
- New tables: tenant_id, RLS enable + force, composite keys, audit columns + trigger where people edit; leak test. The worker sends per school inside that school's tenant context, as the fee check does.
- One school with thousands of alerts at 8 am must not delay the others: small batches per school in turns, bounded parallel sends, no DB connection held during a push call.
- Notification sending lives in core or its own module, so fees and announcements can use it later, but nothing for them is built now.

**Out of scope:** WhatsApp, SMS, e-mail, fee alerts, announcements, staff alerts, inbox of old alerts, chat, offline attendance, per-child mute.

## Backend
**Verdict: security fixes done (M1, M2, L1, L2, L6).** Full API suite 367 passed, 2 skipped (no Pango on Windows). ruff, format, mypy, client check clean. No real push service called. Not committed.
**CHANGED after security (frontend, read this):** response shapes are the same. (1) The API needs `VAPID_PUBLIC_KEY`; without it `sending_configured` is false even if a private key is set. (2) `GET /attendance/alerts`: a teacher now gets counts and list for their own class sections only (office with `academics.manage`: the branch). (3) Present/late text has "(8:05 AM)" only for a mark saved before 11:00 school time.
**Fixed:** M1 (`records.section_ids`; office routes moved to `alerts_office.py`); M2 (each school its own loop, 10 sends; 100 in all; 5 DB turns; no claim after 45 s, no send after 200 s, the row is handed back); L1; L2 (same mute or phone call writes nothing); L6 (`Phone` repr too). Rows older than 90 days go in the nightly cleanup (1000 at a time; DELETE grant + index added to `0022`). Queue query no longer takes 300+ ms when row estimates are off. L3, L4, L5, L7 open.
**Hanging school test:** 60 alerts of school 2 arrive in 2.9 s beside a hanging school, 2.5 s alone.

**Parent** (`/api/v1/parent`; role parent; module `attendance` + flags `parent_portal`, `attendance_alerts`; off = 403)
- `GET /alerts` -> `{sending_configured, public_key|null, mute_present, phones}`
- `PUT /alerts/phone` `{endpoint, p256dh, auth}` -> `{phones}` (max 5, oldest dropped); 409 not set up; 422 unsupported push service. Safe to repeat.
- `POST /alerts/phone/off` `{endpoint}` -> 204 · `PUT /alerts/mute` `{mute_present}` -> same
**Office** (`/api/v1/attendance`; same two flags)
- `GET /alerts?date&page&page_size(50, max 200)` (`attendance.view`, own branches) -> `{date, today, sending_configured, messages:{waiting,sent,failed,expired}, children_failed, children_no_login, children_no_phone, items:[{student_id, admission_no, name, class_name, section_name, problem: failed|no_login|no_phone}], total, page, page_size}`
- `GET /alerts/settings` (`attendance.view`) · `PUT /alerts/settings` `{undo_minutes: 0..30}` (`settings.manage`); default 5
**Auth:** `POST /auth/login` and `/auth/logout` take optional `push_endpoint` (login: the phone leaves any OTHER login; logout: the phone stops).

**Service worker payload (JSON):** `{"v":1,"title":<school name>,"body":<text>,"icon":<school logo path|null>,"url":"/parent/attendance?child=<id>","tag":"attendance-<child>-<date>","date":"YYYY-MM-DD"}`. Use `tag` with `renotify: true`; fall back to the manifest icon.
**Frontend:** subscribe with `userVisibleOnly: true` and `public_key`; send `keys.p256dh`/`keys.auth` flat. Re-PUT on every app load while permission is granted (a password change ends it); if the browser's key differs from `public_key`, unsubscribe first. Sign-in (any role) and sign-out send `push_endpoint`; sign-out also calls `unsubscribe()`. Blocked / unsupported / iPhone texts are client side.

**Env** (lead: `.env.example`, root `.env`): `VAPID_PUBLIC_KEY=` (api + worker), `VAPID_PRIVATE_KEY=` and `VAPID_SUBJECT=mailto:...` (worker only). Make them: `cd apps/api && uv run python -m scripts.vapid_keys`. The worker stays off if the public key is not the private key's pair. Empty = everything runs, nothing is sent. A worker without the private key is not visible to the office (rows wait, then expire). `infra/docker-compose.yml` updated; rebuild images.
**Library:** `http-ece==1.2.3` (web-push-libs encryption) + our PyJWT/httpx, so we own the request (no redirects) and add no second HTTP stack as `pywebpush` would (aiohttp, requests). Arq as is: cron every 30 s.

**Files:** new `core/push.py`, `modules/attendance/alerts.py`, migration `0022` (`push_subscriptions`, `attendance_alerts`, `attendance_settings`, `users.mute_present_alerts`, flag), `scripts/vapid_keys.py`, `tests/test_attendance_alerts.py`; changed `records.py`, attendance `__init__`, `auth.py`, `tenancy.py`, `worker.py`, pyproject/lock, conftest, isolation test, api-client.

**Behaviour:** only rows a save inserted or changed are queued (today only); each change restarts the window; the worker sends the attendance status as it is at send time. Claim (SKIP LOCKED, 5 min lease, 20 rows) -> send with no DB connection -> mark. Retries after 1/5/15/30 min, 5 tries; 404/410 removes the phone.
**Rare duplicate:** worker dies after send before mark, or the push service accepts but its answer is lost: sent again, same tag/topic. **Rare loss:** phone offline past school midnight or worker down past it (by design); one of two phones fails while the other gets it.
**Save time, class of 60, 2 guardians each** (local, busy PC, medians of 10, 3 runs): 247-260 ms with alerts, 168-251 ms without.
**Security, look at:** `core/push.py` (allow-list, keys never logged or returned, `httpx` logger raised to WARNING); phone ownership via `token_version`, login/logout release, refresh replay; `push_subscriptions` not in `audit_log` (holds secrets).
**Known gaps:** allow-list is FCM, Mozilla, Apple, Windows (a browser on another service gets 422); a resave of the same status does not retry a failed alert; "reachable" for past days is as of now; present/late time is the time of the mark; no rate limit on the phone routes; not tried with a real browser. Leftover: empty `apps/api/tests/env.sh` made by mistake (`rm` denied): delete, do not commit.

## Security
**Verdict: PASS (backend after fixes, 0022, worker, compose, web, `sw.js`). No critical, high or medium open.** Second check 2026-12-26, on `0022` downgraded and applied again, plus a fresh stack for the web.

**Earlier findings, re-tested**
- **M1 fixed:** G1's teacher counts 1 waiting where the office counts 2, G2's child is not listed; a teacher without a class gets zeros; teacher setting the window 403.
- **M2 fixed:** 60 alerts beside a hanging school all left in 0.9 s (was 20 of 60). Ten hanging schools at once still fill the 100 slots (read, by design; next runs help).
- **L1, L2, L6 fixed:** odd endpoint 204 / login 200; 50 same mutes = 1 audit row; the API runs with the public key only; `Phone` repr hides the address.
- **90-day delete:** 91 days old removed, 90 kept, attendance untouched. DELETE is granted to `fss_app` (so the API role too), not `fss_platform`; deleting another school's rows or without a school context removes 0. Not in `audit_log` (queue rows; the attendance itself is audited): accepted.
- **Open, low:** L3 (window 0 = one push per toggle), L5 (no "turn off on all phones"), L7 (`pillow` CVE-2026-137940, older than this slice, no fix listed). L4: the web side is done; cookies copied before sign-out still register a phone until the access token ends (max 15 min, reproduced).

**New, all low (fss-frontend)**
- **W1** `lib/parent/alert-actions.ts:40` `setMutePresent` has no `owner` check. Reproduced: parent A's old tab, parent B signed in since: the mute switch there changed B's setting, so B stops getting "present" alerts unknowingly. Pass `owner` as in `savePhone`.
- **W2** `app/(parent)/parent/alerts/phone/route.ts:14` reads the body before the session: a caller without a login can make the server parse up to 10 MB (Next's cap, reproduced with 20 MB). Refuse a `content-length` over about 4 KB first.
- **W3** `app/manifest/[school]/icon/[size]/route.tsx:20`: public and drawn on every request (60 badges at once 1.8 s, 60 icons of 512 px 2.5 s). For an Urdu or emoji short name `next/og` has code to fetch a font or picture from Google Fonts / jsDelivr (read; the Urdu badge took 1.2 s against 0.05-0.08 s). `0xC0` and `%20192` count as 192. Older than this slice, the badge adds to it. Bundle a font, cache the result, match the size as text.

**Reproduced, held (web)**
- **Lead's `savePhone(phone, owner)`:** turn on in A's old tab with B signed in: refused, B 0 phones, browser subscription dropped. Route: other, missing or object owner 403.
- **Route:** missing, foreign, `null` or other-port origin 403, also with a forged `x-forwarded-host`; `text/plain` 415; no session goes to login; internal address, staff login and flag off are refused (502) and save nothing.
- **`sw.js`:** 12 hostile payloads: a tap leads only to `/parent` or the child page; icons stay on this site; bad JSON or address shows the school's plain text; HTML is plain text; long text is cut. No caches or IndexedDB. Headers right, 404 on the platform host, `?school=` on it changes no cookie.
- **Sign-out:** phone released on browser and server, session cookies gone, leaving cookie 120 s and it blocks the route. Staff signing in on A's phone without waiting: A's phone released.
- **Badge input:** `<b>`, emoji, Urdu and blank names give a PNG; unknown school 404; line break in the slug 503, no header injected.
- No push address in web or API logs of my runs.

**From the first check, still valid:** SSRF list (29 addresses), slow or hostile push answers, phone ownership across schools, RLS/FK/grants, RFC 8291 vector, no double send with 4 workers. Re-run now: ownership, isolation, races, URL fuzz, stored bad address.

**Lead:** `0022` changed in place. A database that already has the older `0022` lacks the DELETE grant and index: downgrade to 0021 and upgrade.
**Not checked:** real push service, phone, iOS, real `pushsubscriptionchange`, real arq/Redis run, load with many schools, production host routing (dev uses `X-Tenant`).
**Commands:** own API probes 12/12 (one after fixing my script), web probes ran to the end; spec 39 8/8, vitest 233/233, `tsc` clean, all with the lead's change.

## Frontend
**Verdict: done, ready for security (frontend + sw.js) and pwa-mobile.** `apps/api` not touched. Not committed.

**Screens** (API mode; flags `attendance_alerts` + `parent_portal` + module `attendance`; off = nothing shown, no worker registered)
- Parent `/parent/more`: alerts card (turn on/off on this phone, stop "present" alerts; texts for blocked, unsupported, iPhone Home Screen, not set up). Permission is asked only on the tap.
- Parent `/parent`: the same as a hint until turned on or "Not now" (kept in localStorage as school:user).
- Office `/admin/attendance` (`attendance.view`; `?date`, `?alerts_page`): counts, not-reached/failed list, waiting time 0-30 (`settings.manage` only). Wording fits a teacher's own classes.

**Service worker** `public/sw.js`: push, notificationclick, pushsubscriptionchange; no fetch handler, no cache. Registered at `/` as `/sw.js?o=<school:user>&n=<school>&b=<text>`. No-cache + CSP headers, 404 on the platform host, proxy never refreshes tokens on it. Bad payload: plain school text; tap goes only to `/parent/attendance?child=<uuid>` or `/parent`. SVG/foreign icon: the school's app icon.
**Sign-out / login:** browser unsubscribes first (works with API down or session expired); cookie `fss_alerts_leaving` stops any tab or the worker re-registering until next sign-in; an expired access token is refreshed before logout; login and logout send `push_endpoint`; another login's subscription is dropped, never taken over.
**Worker route:** `POST /parent/alerts/phone` (same origin, same login). **Manifest:** already installable; no change.
**Files:** new `lib/parent/{push,alerts,alert-actions}.ts`, `components/parent/{alerts-card,api-alerts}.tsx`, `components/roll-call/{alerts-panel,undo-form}.tsx`, `lib/roll-call/undo.ts`, tests; changed `sign-out-form`, `login-form`, `auth/actions`, `proxy.ts`, `next.config.ts`, `messages/en.ts`.

**Runs** (own stack, final backend code): vitest 230/230; `tsc`, `eslint` clean; mock `teacher-parent` + `shell` 47/47. e2e-api: 39 8/8, 39-unset 1/1 (API without keys), 38 7/7, 37 4/4, 32 4/4, 13 + 14 pass. Spec 37 needs a fresh database (fails after 38 marks today). Push manager is faked; the worker is real and gets pushes from devtools.
**Try it:** flag `attendance_alerts` on for al-noor (Super Admin, pilot); env `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`. `/login?school=al-noor` as `admin` / `fss-dev-pass-2026` to make a parent login, sign in as that parent, More > Turn on alerts.
**For pwa-mobile:** real Android Chrome and iPhone 16.4+ added to Home Screen (separate sign-in there); tap on a notification with app closed/open and signed out; icon and school name on the lock screen; turn off then on; sign out offline; office panel with a long list. Screenshots: `screenshots/m3-attendance-alerts/`.
**Not tested:** real push service or phone, a real `pushsubscriptionchange`, two tabs at once (only the cookie rule), the teacher's view of the panel in a browser.
**API, open:** no "turn off on all phones" (L5); L3, L4 server side. Lead: `.env.example` needs `VAPID_PUBLIC_KEY`.

## PWA / Mobile
**Verdict: PASS** (with a real-phone check still owed). `apps/api` not touched. Not committed. Ran on the final backend and `0022`.

**Checked** at 360, 390, 768, 1280: alerts card on Home and More (off, on, blocked, unsupported, iPhone browser / installed, not set up, turn-on error, slow network, offline mute), "Not now", mute switch, office summary and list over 3 pages with long, Urdu and unbroken names, undo setting. No sideways scroll (also forced RTL), no control under 44px, state is always text, switch and buttons have names.
**Worker (Chromium):** correction replaces the day's alert (`tag` + `renotify`); renamed version takes over with nothing waiting; scope `/`; no caches or IndexedDB; manifest has no errors, only Chrome's "incognito" install note. Per-school `id`/scope is per origin.
**Two tabs:** sign-out in one stops the phone and the other goes to sign-in on reload; another parent signing in gets the phone off.

**Fixed**
- Android status bar: school-initials monochrome `badge` (`/manifest/<school>/icon/badge`, 96px); before it was the browser's icon.
- Tap with that child's page already open only focused it, showing the day as it was before the mark: it now reloads it.
- Sign-out, "turn off" and another login now close alerts already in the tray (they name a child).
- Office class list and every parent page no longer wait for the alerts API (`Suspense`).
- Texts: iPhone steps (Share may be under "..."), unsupported browser mentions iOS 16.4.

**Open (low)**
- fss-frontend: a tab left open from parent A, after parent B signed in elsewhere: "Turn on" there saves the phone to B but the worker is A's, so B's next load turns it off again (server keeps a dead address until a push gets 410). No alert reaches the wrong login. Fix idea: `savePhone` checks `owner`, as the worker route does.
- Staff signing in after a parent's session expired (no sign-out) leaves old alerts in the tray.
- A tap with the app open on another page opens a new window (not navigated).

**Runs:** vitest 233/233; `eslint`, `tsc` clean; e2e-api 32 + 37 + 39: 16/16 on a fresh database; 39-unset 1/1; mock `teacher-parent` + `shell` 47/47.
**Not tested:** real push service or phone, a real tap on a notification (unit test only), iOS Safari, installed app, screen reader by ear, Lighthouse, real `pushsubscriptionchange`.
**Try on a phone (Android Chrome; iPhone 16.4+ from the Home Screen):** turn on, mark absent, see school name, icon and badge on the lock screen; correct to late (one alert, rings again); tap with app closed / open; sign out and check the tray is empty.
**Screenshots:** `screenshots/m3-attendance-alerts/pwa-*.png`. **Leftovers:** stopped stacks `fss-m5pwa3-*`, `fss-m5pwa4-*`; stray `apps/api/tests/env.sh` still to delete.

## QA
**Verdict: READY FOR OWNER** (2026-12-26). No critical, high or medium fault. Application code not touched; not committed.

**Runs** (private stacks, `0022` from scratch, also down to 0021 and up; fake push service only)
- API pytest in Linux with PDF tests: 369 passed, 0 skipped. ruff, format, mypy, generated client, eslint, tsc clean. vitest 233/233. Mock e2e 89/89.
- API-mode e2e: every spec passed, 307 tests, 3 skipped (API-down and lockout ones). Not in one pass: first run 3 failures, all test or setup faults, rerun green: 17 (stale "no Fees link for a parent" since parent views; fixed), 23 (my stack lacked `LOGO_BASE_URL`), 40 (my new teacher check counted the count rows too).
- New `e2e-api/40-attendance-alerts-chain-api.spec.ts`, 15 tests (needs the worker + fake service, env in its header): web, API, Redis, two real arq workers, payloads decrypted.

**Verified:** undo window (only the last status, sent by the worker's own schedule); corrections, same status, leave; two guardians, siblings, two phones, muted present; unlinked, disabled, flag, module, suspended school between save and send; worker down past midnight = expired (row date shifted); 404/410; retry after 1 then 5 min; two workers, 45 alerts, each once; no keys (save works, office and parent told); teacher sees own sections (API + screen at 360px); window 0-30 and who may set it; time only before 11:00; 90-day cleanup; two schools, same names and phone; old tab of parent A with B signed in changes nothing; worker route 403 / 413 (too big, no length) and the real `sw.js` handler's post passes.
**Save time,** class of 60, 2 guardians each: 124-128 ms without alerts, 151-162 ms with.

**Findings (all low, none blocks)**
- Scope says a mark "cleared" after sending gets a correction; the code skips it. No screen or API can clear a mark today (fss-backend, only if one is added).
- A worker without the private key while the API has the public key: office is not told, rows expire (known; check both after deploy).
- Not checked: that `.env.example` lists the three `VAPID_*` names (reading it is denied to me). Lead to check before the PR.
- Accepted before: L3, L5, L7, rest of L4, W3, tap opens a new window.

**Not tested:** real push service or phone, iOS, installed app, a real tap or real `pushsubscriptionchange`, HTTPS / production host routing, load with many schools, the steps below on a phone.

**Owner: try on a real phone** (dev data only)
1. `cd apps/api && uv run python -m scripts.vapid_keys`; put `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:...` in the root `.env`.
2. `make dev` (rebuilds: new library; starts the worker), `make migrate` (`0022`; if an older `0022` was applied: `alembic downgrade 0021` first), `make seed`.
3. Web in API mode as usual (`API_URL`, `FSS_DEV_TENANT_HEADER=1`, `FSS_ENV=local`), rebuilt.
4. Super Admin console: flag `attendance_alerts` to pilot and on for al-noor (`parent_portal` and Attendance on).
5. Phones need https. Android shortcut: USB, PC Chrome `chrome://inspect` > Port forwarding 3000, open `http://localhost:3000/login?school=al-noor` on the phone. iPhone: an https address, then Add to Home Screen.
6. Login source: `scripts/seed_dev.py` (dev only). As admin make a parent login for a student; sign in on the phone; More > Turn on alerts. Mark that child Absent; wait 5 minutes (or set 0). Change to Late: one "Update" message.

**Leftovers:** stopped stacks `fss-qa16-*`, `fss-qa16t-*`, `fss-qa16f-*`, `fss-qa16g-*` (and volumes, images); stray `apps/api/tests/env.sh`: delete, do not commit.
