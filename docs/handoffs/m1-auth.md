# Handoff: M1 slice 1: users, login per school, password change/reset, auth by default

- **Milestone:** M1 (auth, roles, branches + Super Admin v1)
- **Branch:** feature/m1-auth
- **Feature flag:** n/a (core; login is not a toggleable module)
- **Goal (one line):** A school user logs in on their own school's portal with username + password, gets a short-lived token bound to that school, must change a first-login password, can reset a forgotten password by a one-time link, and every school-data endpoint requires a valid token for the same school.
- **Scope (RULES R2.1, R2.4, R1, R3; DB-ARCHITECTURE `users` row):**
  - **Backend (fss-backend):**
    - Migration: `users` (tenant table via `tenant_table()`; id, username, email, phone, password_hash, status active/disabled, last_login_at, must_change_password, failed_login_count, locked_until; `unique(tenant_id, username)`, case-insensitive username) and `password_reset_tokens` (tenant table; user_id, token **hash** only, expires_at ≤ 30 min, used_at). Same username in two schools is allowed and they are different people (R1.6, R2.1).
    - Passwords: **argon2id** only (argon2-cffi / passlib argon2), rehash on login if parameters change; minimum length + simple deny-list; never logged or returned.
    - Login `POST /api/v1/auth/login` on the resolved school: username + password → access token (JWT, ~15 min, claims: `sub` user id, `tid` tenant id, `jti`, `exp`, `iat`; HS256 or EdDSA with key from env, never hard-coded) + refresh token (opaque, stored **hashed** in a tenant table, rotation on use, revoke on logout/password change). Return refresh as an httpOnly, Secure, SameSite=Lax cookie **set by the web server**, not exposed to browser JS; document the contract for the web.
    - Same generic error for wrong user / wrong password / disabled; lockout or backoff after N failures (e.g. 5 → 15 min); constant-time compare.
    - `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me` (user id, username, must_change_password; roles come next slice), `POST /auth/change-password` (needs current password; clears `must_change_password`; revokes other refresh tokens).
    - Reset: `POST /auth/forgot-password` (always 202, no user enumeration; creates token, "sends" the link via a mailer interface: dev implementation logs the link with the token, prod implementation is a stub to fill later), `POST /auth/reset-password` (token + new password, single use, expires).
    - **Auth by default (security T1):** every route under `/api/v1` requires a valid access token whose `tid` equals the resolved tenant; only `/api/v1/tenant` and the auth endpoints are public by explicit opt-in. `app.user_id` comes from the token `sub` (replace the fixed dev user; keep a dev-only override only if needed for seed, behind DEV_MODE). A route-auth test fails if any `/api/v1` route is public without being on the opt-in list. A token from school A on school B → 401.
    - `must_change_password` users can only call `/auth/me`, `/auth/change-password`, `/auth/logout` (403 elsewhere).
    - Seed (dev): per demo school one user per default role username (`admin`, `principal`, `accountant`, `teacher`, `parent`) with a known dev password and `must_change_password=true` for one of them; document them in the handoff (dev only).
    - Carry-over deploy prerequisites that are cheap now: C4 (`/docs`, `/redoc`, `/openapi.json` only when `APP_ENV=local`), S2 (`persist-credentials: false` in CI), S4 (narrow Makefile export to the API targets).
    - Update `make openapi` output and keep the stale checks green.
  - **Frontend (fss-frontend):** replace the mock role-button login with a real login form **in API mode** (keep the mock role buttons only in mock mode): username + password (zod), generic error, lockout message; Next.js server action/route handler calls the API, stores the access token server-side (httpOnly cookie, short) and the refresh token as httpOnly cookie; automatic refresh on 401; logout; first-login "change your password" screen that blocks the app until done; "Forgot password" → request screen (always the same "if the account exists, we've sent a link" message) and reset screen from the link. Role-based area routing in API mode is the next slice (roles); for now land on a simple signed-in home showing the user from `/auth/me`. 360px, i18n strings, loading/error states.
- **Out of scope:** roles/permissions/branch scope (slice 2), super admin auth + 2FA (slice 3), real email/SMS provider, OTP by SMS, remember-me beyond refresh rotation, rate limiting at the proxy.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☐ · qa ☐ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

## Backend

_fss-backend, 2026-12-22. Not committed (the lead commits)._

### What changed
- **Migration** `apps/api/migrations/versions/0004_users_auth.py` (revises 0003; downgrade drops the 3 tables; down/up checked on the dev DB). All three tables go through `tenant_table()`: RLS ENABLE + FORCE, `tenant_isolation` policy, PK `(tenant_id, id)`, audit columns + `audit_stamp`. fss_app gets SELECT, INSERT, UPDATE only (no DELETE).
  - `users`: username, email, phone, password_hash, status (`active`|`disabled`), last_login_at, must_change_password, failed_login_count, locked_until, token_version. Unique `(tenant_id, lower(username))`. CHECKs: username `^[A-Za-z0-9._@-]{1,64}$`; password_hash must start with `$argon2id$`, so a plaintext password can't be stored even by mistake.
  - `refresh_tokens`: user_id (composite FK `(tenant_id, user_id)`), token_hash (sha256 hex, CHECK), expires_at, revoked_at. Unique `(tenant_id, token_hash)`.
  - `password_reset_tokens`: the same plus used_at. CHECK `expires_at <= created_at + 30 min`, enforced in the DB as well as in config.
  - **No `audit_log` trigger on these 3 tables**: `log=False`, so password hashes and token hashes are never copied into the append-only log. They still get the `created_by`/`updated_by` stamps.
- **New code**
  - `app/core/passwords.py`: argon2id via argon2-cffi defaults, rehash check, policy (10–128 chars, deny-list or fewer than 4 distinct characters, must not contain the username), dummy verify for unknown users.
  - `app/core/tokens.py`: HS256 JWT plus opaque tokens (sha256 stored).
  - `app/core/mailer.py`: `Mailer` protocol. `DevLogMailer` is used only when `APP_ENV=local`; otherwise `NotConfiguredMailer` logs a warning without the token.
  - `app/auth.py`: the endpoints below.
- **Changed**
  - `app/core/tenancy.py`: auth by default; `dev_user_id` removed.
  - `app/core/config.py`: `JWT_SECRET` required and at least 32 characters; token and lockout settings; the reset lifetime is capped at 30 min.
  - `app/main.py`: docs only when local (C4); includes the auth router.
  - `app/api_v1.py`, `app/core/schemas.py`, `app/core/modules.py`: documented 401 responses.
  - `scripts/seed_dev.py`: users; refuses to run unless `APP_ENV=local`.
  - `Makefile`: the export is narrowed to `migrate seed openapi test-api lint-api` (S4).
  - `.github/workflows/ci.yml`: `persist-credentials: false` (S2) and a CI-only `JWT_SECRET`.
  - `infra/docker-compose.yml`: `JWT_SECRET: ${JWT_SECRET:?...}` on the api service.
  - New deps `argon2-cffi`, `pyjwt` in `pyproject.toml` / `uv.lock`.
  - `packages/api-client/openapi.json` and `src/schema.d.ts` regenerated.
- **Tests**
  - New `tests/test_auth.py` (25 tests).
  - The existing tests now authenticate through `School.headers()` in conftest; each test school gets a `staff` user.
  - The leak test covers `users`, `refresh_tokens` and `password_reset_tokens`, and checks that fss_app cannot DELETE from any of them.
  - Guards: a short `JWT_SECRET` is refused; reset lifetime is capped; docs are served only when local.
  - `test_modules_flags`: `/api/v1/auth/*` is treated as core, so no module guard is expected there.

### Auth contract (exact)
All endpoints run on the school resolved from `Host`; an unknown host is 404 and a suspended school is 403, both before any auth. Bodies are JSON. Errors are `{"detail": "<message>"}`.

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `POST /api/v1/auth/login` | public | `{username, password}` | 200 `TokenPair` | 401 `invalid username or password` (wrong user, wrong password or disabled: same message); 429 `too many failed attempts, try again later` (locked) |
| `POST /api/v1/auth/refresh` | public | `{refresh_token}` | 200 `TokenPair` (rotated: the old refresh token is now dead) | 401 `invalid or expired refresh token` |
| `POST /api/v1/auth/logout` | bearer (must-change OK) | optional `{refresh_token}` | 204 | 401 |
| `GET /api/v1/auth/me` | bearer (must-change OK) | none | 200 `{id, username, must_change_password}` | 401 |
| `POST /api/v1/auth/change-password` | bearer (must-change OK) | `{current_password, new_password}` | 200 `TokenPair` (new pair; **all earlier access and refresh tokens die**) | 400 `current password is incorrect` / `new password must be different` / policy message; 401 |
| `POST /api/v1/auth/forgot-password` | public | `{username}` | **always** 202 `{"detail":"if the account exists, a reset link has been sent"}` | none |
| `POST /api/v1/auth/reset-password` | public | `{token, new_password}` | 200 `{"detail":"password updated"}` | 400 `invalid or expired reset link` or a policy message (on a policy error the link stays usable) |

- `TokenPair` = `{access_token, token_type: "bearer", expires_in: 900, refresh_token, refresh_expires_in: 1209600, must_change_password}`. Lifetimes are in seconds: 15 min access, 14 days refresh.
- Policy messages, which can be shown as-is (they need i18n keys): `password must be at least 10 characters`, `password must be at most 128 characters`, `password is too common`, `password must not contain the username`.
- **Every other `/api/v1` route** needs `Authorization: Bearer <access_token>`, and the token's `tid` must equal the host's school. Otherwise the response is 401 `not authenticated` with `WWW-Authenticate: Bearer`. This covers a missing, invalid or expired token, a token from another school, a disabled user, and an old token after a password change.
- A must-change user gets 403 `password change required` everywhere except me, change-password and logout.
- Public routes (enforced by `test_every_api_route_declares_auth`):
  - `/api/v1/tenant`
  - `/api/v1/auth/login`
  - `/api/v1/auth/refresh`
  - `/api/v1/auth/forgot-password`
  - `/api/v1/auth/reset-password`
- **Reuse detection:** presenting a refresh token that was already rotated or revoked revokes **all** of that user's refresh tokens. Two tabs refreshing at the same moment can trigger it, so see the frontend notes.
- **Lockout:** 5 wrong passwords lock the account for 15 min (429). The lock is per school and per user. A successful login resets the counter.

### Notes for fss-frontend
- **Tokens stay server-side.** The Next.js server (route handler or server action) calls the API with the browser's `Host` forwarded, since the API picks the school from Host. It then sets:
  - `fss_at` = access_token: httpOnly, Secure, SameSite=Lax, Path=/, Max-Age = `expires_in`.
  - `fss_rt` = refresh_token: httpOnly, Secure, SameSite=Lax, Max-Age = `refresh_expires_in`. Path `/` or the auth route only.
  - In local http dev, Secure can't be set on `http://*.localhost`; only drop it when not in production.
  - Browser JS never sees either token, and neither is ever put in a URL or in localStorage.
- **Refresh.** On a 401 from the API, call `/auth/refresh` once with `fss_rt` in the **body**, replace both cookies, and retry once. If refresh fails, clear the cookies and go to login.
  - Serialize refreshes per session (one in-flight refresh). Otherwise parallel requests replay the same refresh token, and reuse detection logs the user out everywhere.
- **Logout:** POST `/auth/logout` with the bearer token and `{refresh_token}`, then clear both cookies. The access token stays valid until it expires (at most 15 min); that is by design.
- **First login:** if `must_change_password` is true in the login response or in `/auth/me`, show only the change-password screen. The `TokenPair` it returns replaces both cookies, because the old ones are dead.
- **Reset link:** the API produces the path `/reset-password?token=<token>` and the web builds it on the school's own host. Dev: the link is in `docker logs fss-lms-api-1`, on the line `DEV MAIL (local only): ...`. Prefix it with the school host, e.g. `http://al-noor.localhost:3000`.
- **Messages to show:**
  - 401 on login: a generic "wrong username or password".
  - 429: "too many attempts, try again in 15 minutes".
  - Forgot password: always the same message.
- Usernames are case-insensitive.
- **Dev users** (dev seed only, both demo schools: `al-noor.localhost`, `city-grammar.localhost`): `admin`, `principal`, `accountant`, `teacher`, `parent`, all with password `fss-dev-pass-2026`. `teacher` has `must_change_password=true`. Roles are not modelled yet; slice 2 adds them. `make seed` does not overwrite existing users.
- `/docs` is only served when `APP_ENV=local`. Use the committed `packages/api-client/openapi.json` and its types. The new operation ids are `login`, `refreshTokens`, `logout`, `getMe`, `changePassword`, `forgotPassword`, `resetPassword`.

### How to run / test
- New required env var **`JWT_SECRET`** (at least 32 random characters; generate with `openssl rand -base64 48`). Add it to the `.env.example` note. `docker compose` / `make dev` refuses to start without it, and the API refuses a short one.
- `make seed` also needs **`APP_ENV=local`** in the shell.
- Run `make dev && make migrate && APP_ENV=local make seed`, then `make test` and `make lint`.

**Results this run** (Windows, Docker):

| Step | Result |
|---|---|
| `make dev` (rebuild), `make migrate` (0003 → 0004), `make seed` | ok |
| `make test` | API 92 passed; web 49 passed |
| `make lint` | clean (ruff, mypy, web typecheck, api-client check) |
| `make openapi` | run twice, identical |
| `make gen-client` | regenerated |
| CI path on a throwaway tmpfs `postgres:16.16-alpine` (roles script → `lint-api` → `migrate` → `test-api`) | 92 passed |
| `make down` | done; only the omni-* and covis-* containers remain |

**Manual curl checks against the running stack:**
- Login on each school: 200.
- An al-noor token works on al-noor and gets 401 on city-grammar; no token: 401.
- 5 bad passwords for `principal` on al-noor, then the right password: 429; the same username on city-grammar: 200.
- Forgot-password for `accountant` on city-grammar returned 202, and so did an unknown user; only the real user produced a DEV MAIL log line.
- Using that link:
  - on al-noor: 400;
  - on city-grammar: 200;
  - reused: 400;
  - the old password now gives 401 and the new one 200.
- `teacher` (must-change):
  - `/branches` gives 403 `password change required` and `/auth/me` gives 200;
  - change-password with a password containing "teacher" gives 400 (policy);
  - with a valid password: 200, the old token now 401, the new token works on `/branches`.
- The dev users were then reset to the seed state (migration down/up plus re-seed).

### Notes for fss-security
- **T1** is closed by the tenancy dependency itself:
  - `CurrentTenantDB` is now authenticated by default, and opting out needs `PublicTenantDB` or `PasswordChangeTenantDB`.
  - The route walk test pins the public set and the must-change set exactly.
  - Another test hits every protected route without a token and expects 401.
- **Token checks.** The token's `tid` is compared with the resolved tenant, and the user is then loaded under RLS. `ver` (users.token_version) kills old access tokens after a password change or reset. A disabled user's tokens stop working on the next request.
- **Writes made before login** use the fixed actor `ANONYMOUS_ACTOR = 00000000-0000-0000-0000-000000000000` in `created_by`/`updated_by`. These are failed-login counters and forgot-password token rows; `audit_stamp` requires some actor.
- **429 on lockout tells the caller that the username exists**, but only after 5 failures. This is a trade-off for a clear message to the user; switch to a generic 401 if you prefer.
- **Remaining enumeration and DoS exposure:**
  - Unknown users burn a dummy argon2 verify, so timing is similar. Forgot-password does a DB insert plus the mailer only for real users, so there is a small timing difference.
  - Lockout lets anyone lock a known username for 15 min. That is per school and per user; there is no IP rate limit yet (out of scope: the proxy).
- **No `audit_log`** on users and the token tables, to keep hashes out of the append-only log. User admin changes (slice 2) will need an explicit audit event without the hash.
- **Mailer and secrets.**
  - The dev mailer logs the reset token at WARNING. It is only selected when `APP_ENV=local`; elsewhere `NotConfiguredMailer` logs without the token.
  - `check_safe_to_start` errors never echo `JWT_SECRET`.
- **Rotation.** Refresh rotation and reuse detection run in one transaction, and the token row is locked with `FOR UPDATE OF r`. A concurrent second refresh with the same token waits, then sees the token revoked and triggers reuse detection, so two sessions can't fork from one token.
- **Fixed in passing:** `/api/v1/auth/*` is now an allowed core prefix in the module-guard route test.
- **Not new but related:** proxy headers are still not trusted for the client IP (audit ip = peer).

### Known gaps
- No roles/permissions yet (slice 2). Any authenticated user of a school can currently call every non-module route, such as creating a branch.
- The production mailer is a stub, so password reset can't be completed in production until an email/SMS provider is wired in.
- No IP-level rate limiting (proxy, out of scope).
- Access tokens can't be revoked individually; they live up to 15 min after logout (password change and reset do kill them via `ver`).
- Expired or used token rows are never cleaned up (needs an Arq cleanup job later, which needs a DELETE grant or a retention design).
- `.env.example` could not be written (permission); the variable is `JWT_SECRET`.

## Frontend

_fss-frontend, 2026-12-22. Not committed (the lead commits)._

### What changed (apps/web)
- **Mode switch:** API mode = `API_URL` set. Mock mode (no `API_URL`, what `pnpm e2e` runs) is unchanged: role buttons, mock areas.
- **In API mode:**
  - the mock `signIn` action refuses;
  - `getRole()` returns null, so a leftover `fss_role` cookie can't open the mock areas;
  - the "Super admin" button is hidden (slice 3).
- **New:**
  - `lib/auth/cookies.ts` (pure): cookie names `fss_at`/`fss_rt`, attributes, `cookieSecure()`, `safeNextPath()`.
  - `lib/auth/single-flight.ts` (pure): one refresh per token.
  - `lib/auth/schemas.ts`: zod rules plus API message → i18n mapping.
  - `lib/auth/form-state.ts`.
  - `lib/auth/api.ts` (`server-only`): school-scoped client, `refreshPair`, `getSession` (GET /auth/me, cached per request), `requireUser`, `callWithAuth`.
  - `lib/auth/actions.ts` (server actions): `login`, `logout`, `changePassword`, `forgotPassword`, `resetPassword`.
  - `app/auth/refresh/route.ts`.
  - Pages: `app/home`, `app/change-password`, `app/forgot-password`, `app/reset-password`.
  - `components/auth/*`: form bits, the 4 forms, the branded `AuthPage` frame.
- **Changed:**
  - `app/login/page.tsx`: the real form in API mode, plus the dev school switcher.
  - `app/page.tsx`: API mode goes to `/home`.
  - `proxy.ts`: refreshes before expiry; a school switch also clears the token cookies.
  - `lib/tenant.ts`: `schoolHeaders()` and `schoolSlug()` extracted so the auth calls share them. No behaviour change.
  - `lib/auth-actions.ts`, `lib/session.ts`, `messages/en.ts` (`auth.*` keys).
- **Tests:**
  - unit: `lib/auth/{cookies,single-flight,schemas}.test.ts`;
  - API e2e: the new `e2e-api/auth-api.spec.ts`; `e2e-api/shell-api.spec.ts` now signs in with the form, and its per-school menu check was dropped (see Known gaps).

### How the session works
- **Login** (server action):
  - calls `POST /auth/login` on the school;
  - sets `fss_at` (Max-Age = `expires_in` − 60 s) and `fss_rt` (Max-Age = `refresh_expires_in`), both httpOnly, SameSite=Lax, Path=/;
  - **Secure unless `FSS_ENV=local`**;
  - then goes to `/change-password` if `must_change_password`, otherwise to `/home`.
  - Neither token ever reaches browser JS, a URL or localStorage; the e2e asserts this.
- **Refresh:**
  1. **proxy.ts**, on GET page loads only (never on prefetches, POSTs or `/auth/refresh`): when `fss_at` is gone but `fss_rt` is present, it refreshes and passes the new access token to the same request. Refused → both cookies cleared. API down → cookies left alone.
  2. A page that gets 401 from `/auth/me` redirects to `/auth/refresh?next=<path>` (pages can't set cookies). That handler refreshes and redirects back; `next` goes through `safeNextPath`, so there is no open redirect.
  3. Server actions use `callWithAuth`: on 401 they refresh once, retry once, otherwise sign out and go to `/login`.
- **One refresh at a time:**
  - all three paths go through `refreshPair`, which keys a process-wide single-flight (`globalThis`) on `slug:sha256(refresh token)`;
  - concurrent callers share one API call;
  - for 20 s afterwards, late callers that still send the old token get the same new pair instead of a replay (which the API's reuse detection would treat as theft).
  - Checked: 3 parallel page loads with an expired access cookie made exactly 1 `POST /auth/refresh` in the API log.
- **Logout:** `POST /auth/logout` with bearer + `{refresh_token}`, then both cookies are cleared, even if the API is unreachable.
- **First login:**
  - `requireUser()` sends a must-change user to `/change-password` from every signed-in page (`/`, `/home`); that page only offers the form and sign-out.
  - The `TokenPair` returned by change-password replaces both cookies.
- **Forgot password:** always the same "If the account exists…" message on 202. A form-level error appears only if the API can't be reached.
- **Reset:**
  - `/reset-password?token=…` with `referrer: no-referrer`;
  - a missing token, or a used or expired one, shows "This link is invalid or has expired" plus "Ask for a new link";
  - a policy error keeps the link usable.
- **Validation:** the same zod schema runs in the browser (instant messages) and again in the action:
  - username trimmed, 1–64 characters; password not trimmed;
  - new password 10–128 characters, counted by code point like the API, at least 4 different characters, must not contain the username (any case);
  - confirm must match; new must differ from current.
  - The API's deny-list stays server-side; its 400 messages map to i18n keys (`apiErrorKey`).
- **Error messages:**
  - 401 on login: "Wrong username or password." (same for an unknown user);
  - 429: "Too many attempts. Try again in 15 minutes.";
  - unreachable: "We could not reach the school's server."
  - Buttons show a pending label while working; the username is kept after an error.

### Routes and who sees them (API mode; every role for now, since roles come in slice 2)
| Route | Signed out | Signed in | Must change password |
|---|---|---|---|
| `/login` | form | → `/home` | → `/change-password` |
| `/forgot-password`, `/reset-password?token=` | form | form | form |
| `/home` (shows `/auth/me`: username; change-password link; sign out) | → `/login` | page | → `/change-password` |
| `/change-password` | → `/login` | form (voluntary) | form + "temporary password" notice, sign out |
| `/admin`, `/teacher`, `/parent`, `/platform` (mock data) | → `/login` | → `/login` (no role yet) | → `/login` |

In mock mode `/home`, `/change-password`, `/forgot-password` and `/reset-password` return 404, and `/login` keeps the role buttons. Feature flag: n/a (core).

### How to open it locally
1. Export the dev env from the Backend section plus `JWT_SECRET` (32+ characters) and `APP_ENV=local`.
2. Run `make dev && make migrate && make seed`.
3. Run `cd apps/web && pnpm build && API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 FSS_ENV=local pnpm start -p 3200`.
4. Open `http://localhost:3200/login?school=al-noor` (or `?school=city-grammar`).

Users: `admin`, `principal`, `accountant`, `parent` / `fss-dev-pass-2026`; `teacher` (same password) is the must-change user. The reset link is in `docker logs fss-lms-api-1` (`DEV MAIL` line): open `http://localhost:3200` + that path.

**Resetting the dev users after the API e2e.** `make seed` is **not** idempotent for passwords (`ON CONFLICT DO NOTHING`), so use the backend's method:
```
cd apps/api && uv run alembic downgrade 0003 && cd ../.. && make migrate && make seed
```
This drops and recreates only the 3 auth tables. I did this after my runs; afterwards `teacher` logs in with `must_change_password: true` again and the city-grammar `accountant` logs in with the seed password.

### Checks (2026-12-22, repo root)
| Check | Result |
|---|---|
| `pnpm lint` | clean |
| `pnpm typecheck` | clean |
| `pnpm --filter @fss/api-client check` | in sync |
| `pnpm test` | 13 files, 73/73 |
| `pnpm --filter web build` | OK |
| `pnpm e2e` (mock mode) | 89/89 |

`pnpm --filter web e2e:api`: 7 passed, 1 skipped (API_DOWN only). It covers:
- login checks, generic error, case-insensitive username, httpOnly cookies, no token in `document.cookie`, localStorage or HTML;
- expired access cookie → one refresh, session survives, refresh token rotated;
- the must-change flow: blocked `/home` and `/`, policy and wrong-current errors, success, logout, the old password refused and the new one accepted;
- forgot (unknown and real user, same message) → link from the API log → mismatch error → reset → the link refused on reuse → old password refused, new one accepted;
- lockout message;
- per-school branding, manifest, unknown school.

Afterwards I reset the dev users and ran `make down`.

### Known gaps / decisions
- Role routing is slice 2, so in API mode the mock areas are unreachable. The per-school module menu is checked only in mock e2e for now.
- The single-flight is in-process. More than one web instance needs sticky sessions or a shared store (deploy slice).
- The 20 s grace window means a stolen, already-rotated refresh token presented within 20 s of the rotation gets the new pair, instead of triggering reuse detection.
- The `?school=` dev switcher and the `fss_school` cookie remain (C2, deploy slice). Switching school clears the browser's tokens but does not revoke the old school's refresh token on the API.
- A page that gets 401 redirects through `/auth/refresh`. If the API is down at that moment, the user lands on `/login` with the cookies kept.
- A must-change user whose access cookie expires while on `/change-password` is redirected through `/auth/refresh` when they submit, and the typed values are lost. This is rare: the cookie lasts 14 minutes.
- The production cookie `Secure` flag depends on `FSS_ENV` not being `local` in production. Any other value, or none, means Secure.

### What fss-pwa-mobile should check (360px, phone first)
- `/login`, `/change-password`, `/forgot-password`, `/reset-password?token=x`, `/home`:
  - no horizontal scroll;
  - inputs and buttons at least 44px, 16px input text (no iOS zoom);
  - password-manager autofill (`autocomplete` username/current-password/new-password; a hidden username field on change-password);
  - error text readable under its field;
  - the alert box.
- The home header with a long school name and the Sign out button at 360px.
- The keyboard on phones: `autocapitalize`/`autocorrect` are off on the username field.

### What fss-security should check
- Cookie attributes and the `FSS_ENV=local` Secure exception (`lib/auth/cookies.ts`).
- Tokens never reach client components or props: `ChangePasswordForm` gets only the username, and the reset token is passed only to the reset form, as a hidden field.
- The single-flight key and grace window (`lib/auth/single-flight.ts`, `refreshPair`), and proxy refresh limited to GET/non-prefetch requests.
- `safeNextPath` on `/auth/refresh`; the GET refresh route rotates tokens (CSRF there only rotates, nothing else).
- Mock `signIn` refuses in API mode; `getRole()` returns null in API mode.
- The reset page sets `referrer: no-referrer`, and the token is not logged by the web.
- No enumeration: forgot always shows the same message, and login 401 shows the same message for an unknown user. 429 does reveal a locked username (the backend trade-off).
- Server actions re-validate every input; a must-change user can only use change-password, logout and me (the API enforces this as well).

## PWA / Mobile

_2026-12-22, fss-pwa-mobile._ No code changes made.

**Setup:**
- Dev stack with the 0b env plus `JWT_SECRET` and `APP_ENV=local` exported in the shell (no .env files); `make dev/migrate/seed`.
- API mode: `next start -p 3200` with `API_URL`, `FSS_DEV_TENANT_HEADER=1`, `FSS_ENV=local`.
- Mock mode: `next start -p 3201`.

**Cleanup:**
- Dev users restored with the documented reset (`alembic downgrade 0003` → `make migrate` → `make seed`).
- Verified on both schools: `teacher` must change, and `principal`/`accountant` log in with the seed password.
- `make down` run with volumes kept; servers stopped by PID.

### Screens and sizes
| Screen | 360x800 | 390x844 | 1280 | School(s) | Result |
|---|---|---|---|---|---|
| `/login` (API mode) | yes | n/a | yes | both | 2 inputs, 16px text, 44px. Username has `autocomplete=username`, `autocapitalize=none`, `autocorrect=off`, `spellcheck=false`; password has `current-password`. Empty submit shows per-field errors linked by `aria-describedby`/`aria-invalid`. 401 gives "Wrong username or password." with the username kept and the password cleared; mixed-case `Admin` works. The 6th try gives "Too many attempts. Try again in 15 minutes." in the alert box. Tab order is username → password → Sign in → Forgot → switcher. Centred 448px card at 1280. No show-password toggle (none built). |
| `/change-password` (first login, `teacher`) | yes | n/a | n/a | al-noor | Hidden `username` field (`autocomplete=username`) plus current-password and new-password ×2, all 16px/44px. The "temporary password" notice wraps. Errors (contains username, mismatch) show under their fields. On success it lands on `/home`. Sign out is 44px. |
| `/change-password` (voluntary) | yes | n/a | n/a | city-grammar | Same as above, with no overflow. |
| `/forgot-password` | n/a | yes | n/a | city-grammar | Username input with the same keyboard attributes. After submit, the "If the account exists…" status (green on light green, good contrast) and "Back to sign in" (44px). Theme `#1d4ed8`. |
| `/reset-password?token=` | n/a | yes | n/a | city-grammar | `referrer: no-referrer`; 2 × new-password, 16px/44px. A policy error ("too easy to guess") shows under the field. Success shows a status plus a 44px Sign in button. A reused link gives the alert plus "Ask for a new link" (44px). With no token, the alert and link show and the form is hidden. |
| `/home` | yes | n/a | yes | both | 44px Sign out and Change password, no overflow. A 56-character school name is cut with an ellipsis at 360 and Sign out stays 77x44. |
| RTL + strings 1.5x longer (login, change-password, home) | yes | n/a | n/a | city-grammar | No overflow at 360; the header mirrors (Sign out on the left); targets stay at 44px. |
| Mock mode | yes | n/a | n/a | al-noor | `/login` keeps the 5 role buttons (44px) and has no inputs. `/home`, `/change-password`, `/forgot-password` and `/reset-password` return 404. Teacher attendance is unchanged: green header, no overflow, no small targets. |

### Installed-PWA feel (session across reload / app restart)
- Both cookies are **persistent**: `fss_at` has Max-Age 840 and `fss_rt` has Max-Age 1209600 (14 days), HttpOnly, SameSite=Lax, Path=/. So they survive closing the app, and the user doesn't have to sign in again each morning.
- **Cold-start launch:** launching through the manifest `start_url` (`/?school=al-noor`) while signed in lands on `/home` with no login.
- **App reopened after the access cookie expired:** simulated with curl, sending only `fss_rt` (city-grammar `parent`).
  - `GET /home` → 200 "Signed in as parent", and both cookies are re-issued (rotated).
  - The first hop `/?school=` → 307 `/` does not consume the refresh token; the refresh happens on the next GET.

Screenshots (5) in `docs/handoffs/screenshots/m1-auth/`:
- `360-login-lockout-al-noor.png`
- `360-change-password-errors-al-noor.png`
- `390-reset-link-used-city-grammar.png`
- `1280-home-city-grammar.png`
- `360-login-rtl-long-city-grammar.png`

### Notes for fss-frontend (not blocking)
1. **Used or expired reset link:** the password fields and Save button stay visible under the alert, so on a phone the user may fill them in again for nothing. Hiding the form when `linkProblem` is true (as the no-token case already does) would be clearer.
2. **Reset form has no username field.** Chrome logs "Password forms should have (optionally hidden) username fields", and password managers can't tell which account to save the new password under. The reset page doesn't know the username today; the API could return it with the token check later.
3. **No feedback on submit errors:** after a client-side validation error, focus stays on the submit button. Moving focus to the first invalid field (or the alert) would help screen-reader and keyboard users. This is a small a11y improvement.
4. **No confirmation after a first-login password change:** it goes straight to `/home`. A one-line "Password changed" status would reassure users.
5. **Urdu later:** username and password inputs inherit `direction: rtl` under `dir="rtl"`. Add `dir="ltr"` to those inputs when Urdu ships, since usernames are Latin.

**Verdict: PASS**

## Security

_fss-security, 2026-12-22. Reviewed the uncommitted diff and the new files on feature/m1-auth._

**Verdict: PASS.** There are no critical or high findings. M1 and M2 must be fixed before any production deploy, and M2 is cheap enough to fix in this slice. pip-audit and pnpm audit report no known vulnerabilities.

**Verified OK:**
- `users`, `refresh_tokens` and `password_reset_tokens` have RLS enabled and forced, composite PK/FKs, the audit stamp and no DELETE grant. They are in the leak test.
- Usernames are unique per school only and case-insensitive.
- Tokens are bound to one school: the `tid` is compared with the host's school, the user is loaded under RLS, and `ver` and `status` are checked on every request. Refresh and reset tokens from school A are not found on school B (RLS).
- Passwords and tokens: argon2id with a DB CHECK and rehash on login. HS256 with the algorithm pinned and all claims required, and the secret must be at least 32 characters. Opaque tokens are 256-bit and stored as SHA-256 only. Refresh rotation and reuse detection run under `FOR UPDATE`. Reset links last at most 30 minutes (DB CHECK) and are single use.
- Auth by default (T1): the route walk pins the public set and the must-change set, and every protected route returns 401 without a token.
- Enumeration: logins use the same 401 message with a dummy verify for unknown users, and forgot-password always returns 202.
- Web: both cookies are httpOnly, SameSite=Lax and host-only, and Secure unless `FSS_ENV=local`. No token reaches client JS. Server actions rely on Next's built-in Origin check, and `allowedOrigins` is not widened. The GET `/auth/refresh` route only rotates tokens, and `safeNextPath` blocks open redirects. The reset page sets no-referrer.
- Secrets and dev settings: the dev mailer and `X-Tenant` work only in local. The seed refuses to run unless `APP_ENV=local`. `.env*` files are git-ignored, and no secret appears in code or logs outside local.

**Findings:**
- **M1 (medium, fss-backend), argon2 blocks the event loop.** In `app/core/passwords.py` and `app/auth.py:178` (login, change-password, reset), argon2 runs synchronously inside `async def`. Each call takes about 50–100 ms of CPU and 64 MiB of memory. Attack: an anonymous burst of logins, even with unknown usernames, stalls the API for every school. Fix: run hash and verify through `anyio.to_thread.run_sync` with a small `CapacityLimiter` (for example 4), and add the proxy IP rate limit (M3).
- **M2 (medium, fss-backend), lockout can be bypassed with parallel requests.** At `app/auth.py:164-178` the `locked` check reads the row without a lock. Attack: N parallel logins all pass the check before the first failure commits, so the attacker gets N guesses per window, and a correct guess in the batch logs in. Fix: add `FOR UPDATE` to the login SELECT, which serializes logins for one user, or make the success UPDATE conditional on not being locked. Add a parallel test using `asyncio.gather`.
- **M3 (medium, lead / deploy slice), no rate limits yet.**
  - There is no per-IP limit on login, forgot-password or reset-password.
  - Login: default usernames (`admin`, `principal`) are predictable in every school, so password spraying across schools is unthrottled.
  - Forgot-password: an attacker can mail-bomb a user and fill the token table without limit, and earlier links stay valid when a new one is issued.
  - Fix: rate limits at the proxy and app before production, and revoke a user's older unused reset links on each new request.
- **L1 (low, fss-frontend), logout can leave a live refresh token.** At `apps/web/lib/auth/actions.ts:60-62`, when the access cookie has expired, `callWithAuth` rotates the pair first, and logout then sends the old refresh token. The new token stays valid on the API for 14 days. It never reaches the browser, so the risk is small. Fix: revoke using the refresh token from after the rotation, or let `/auth/logout` revoke by refresh token without a bearer.
- **L2 (low, fss-backend), revocation gaps.** Reuse detection does not bump `token_version`, so a thief's access token lives up to 15 more minutes. The web's 20 s grace window also hands the new pair to a replayed old token. Both are acceptable for now; bump the version on reuse.
- **L3 (low, deploy slice), reset token in the URL.** `/reset-password?token=` puts the token in reverse-proxy access logs and in browser history. Fix: strip query strings from proxy logs, or move the token to the URL fragment.
- **L4 (low, fss-frontend / deploy), headers and cookie names.** There is no CSP or `frame-ancestors`, so the login page can be clickjacked. In production, use the `__Host-` prefix for the auth cookies.
- **L5 (low, design note), accepted trade-offs and open items.**
  - A 429 reveals that a locked username exists (the backend trade-off); accepted.
  - The `users` table has no `audit_log` row, because the row holds the hash. Slice 2 must add a redacted audit event for status and role changes (R3).
  - Forwarding the Host header for the production web (TODO in `lib/tenant.ts`) needs a security review when it lands.

**Re-check after fixes:** M2 now, then M1 and M3 in the deploy slice.

## QA

## Backend (fix after security, 2026-12-22)
Verdict: M1 and M2 coded, API lint clean. Tests NOT run (no DB stack; see below).
- M2: `apps/api/app/auth.py` login SELECT now ends with `FOR UPDATE`, so parallel logins serialise per user row and failed attempts count exactly.
- M1: `apps/api/app/core/passwords.py` adds `hash_password_async` / `verify_password_async` (`anyio.to_thread.run_sync`, `CapacityLimiter(4)`). `burn_verify_time` is now async and keeps the dummy-hash verify. All 5 call sites in `auth.py` updated. The sync `hash_password` is kept for tests and seed.
- New test `test_parallel_wrong_logins_lock_exactly` in `apps/api/tests/test_auth.py`. It fires 2x max wrong logins in parallel and expects exactly max 401s and max 429s. It then checks `locked_until` is set and the correct password gets 429.
- Checks: `ruff check`, `ruff format --check` and `mypy` pass (run via `uv run`; `make` is not installed here).
- NOT run: `pytest` and `make test`. The stack is down and there is no root `.env`. Creating it with `cp .env.example .env` was denied by the permission system.
- Unverified: `FOR UPDATE` on `users` under RLS before `act_as` (the SELECT policy must also permit row locking). Run `make dev && make migrate && make test` to confirm.

## Security re-check (2026-12-23)
**Verdict: PASS.** M1 and M2 are fixed. M3 and L1–L5 are still open as listed above.
- **M2 fixed.** At `app/auth.py:163-171`, the login SELECT uses `FOR UPDATE` inside the request transaction (`session.begin()` in `tenancy.py:109`). The transaction commits before the response, so the row lock is held from the read through the counter UPDATE. Under RLS this works: `tenant_isolation` is a FOR ALL policy on `app.tenant_id`, which is set before the query, and fss_app has UPDATE on `users`, which `FOR UPDATE` needs. An empty `app.user_id` does not matter, because the audit trigger only fires on writes, and those come after `act_as`. Under READ COMMITTED, waiting requests re-read the locked row and see the new `locked_until`, so the result is exactly max 401s, then 429s. `test_parallel_wrong_logins_lock_exactly` checks this.
- **M1 fixed.** All 5 argon2 call sites in app code use `*_async`: login verify, login rehash, `_set_password` hash, change-password verify, and the dummy verify. Each runs through `anyio.to_thread.run_sync` with a shared `CapacityLimiter(4)`. A grep finds no synchronous `hash_password`/`verify_password`/`_hasher` calls in `app/` outside `passwords.py`.
- **Unknown usernames take the same time.** `burn_verify_time` checks the password against a dummy hash built with the same hasher settings, through the same limiter. Disabled users take this path too.
- **New, low (fss-backend):**
  - `_dummy_hash()` builds the dummy hash on the event loop at the first unknown-user login, once per process. Fix: warm it at startup.
  - Parallel logins for one username wait on the row lock while each holds a pooled DB connection, so a burst can exhaust the pool. Fix: `SET LOCAL lock_timeout` (for example 3 s) on login. M3 rate limits also help.
- **Tests:** I am using the lead's run: `make test-api` 93 passed, `make lint` clean. My own bare `uv run pytest tests/test_auth.py` did not get past fixture setup (an event-loop RuntimeError, not a code failure), so I did not rely on it.

## QA (fss-qa, 2026-12-23)
**Verdict: READY FOR OWNER.** No bugs found. Slice 1 only (login, password change/reset, auth by default). Roles and branches are slice 2, so per-role area testing is not possible yet.
- Commands: `make e2e` (mock mode, regression) 89 passed / 0 failed. API-mode suite (`playwright.api.config.ts`) 13 passed, 1 skipped (API_DOWN only) / 0 failed. Lead's `make test-api` 93, `make test-web` 73 and `make lint` were not re-run.
- New file `apps/web/e2e-api/auth-isolation-api.spec.ts` (6 tests, all pass):
  - signed-out `/home`, `/change-password`, `/admin`, `/teacher`, `/parent`, `/platform` all go to `/login`;
  - `admin` exists in both schools: both log in separately, an al-noor access token gives 401 on city-grammar (and the reverse), and an al-noor refresh token gives 401 on city-grammar;
  - signing in on al-noor then switching to city-grammar shows the login, not al-noor's session;
  - session survives reload; logout ends it; back button + reload does not reopen it;
  - wrong password and unknown user give the same message, with no horizontal overflow at 360px;
  - double-click on Sign in, plus an Urdu or 80-character username, give a clean generic error.
- Already covered by the existing `auth-api.spec.ts` (all pass): case-insensitive username, httpOnly cookies, no token in JS/localStorage/HTML, expired access cookie gives one refresh, first-login forced change, forgot gives the same message and a single-use link, lockout message.
- Not covered by e2e: link expiry after 30 min (the DB CHECK and the backend tests cover it) and a slow network.
- Environment notes (not app bugs):
  - `pnpm e2e:api` timed out twice at the 240 s `webServer` limit (build + start) on this machine. I started `next start` by hand on :3200 and ran the same specs through a temporary config kept outside the repo. Consider a longer `webServer.timeout` or a pre-built step.
  - `e2e-api` changes the dev users' passwords and locks `city-grammar/principal`. I reset them afterwards (`alembic downgrade 0003`, `make migrate`, `make seed`). Dev users are back to the seed state.
  - The Next server I started on :3200 was stopped by PID. No `.env*` files were created.
- Low, for backlog (from earlier sections, still open): M3 rate limits, L1-L5.

**How to try it (owner):**
1. Start the stack: `make dev`, `make migrate`, `make seed`. In `apps/web`, run `pnpm build`, then `API_URL=http://127.0.0.1:8000 FSS_DEV_TENANT_HEADER=1 FSS_ENV=local pnpm start -p 3200`. Use the dev env from the Backend section.
2. Open `http://localhost:3200/login?school=al-noor` and also `...?school=city-grammar`.
3. Logins: `admin`, `principal`, `accountant`, `parent` with password `fss-dev-pass-2026`. `teacher` has the same password, but it forces a password change first. Usernames are the same in both schools, but they are different people.
4. Things to click: a wrong password gives the same message as an unknown user; 5 wrong tries lock the account for 15 minutes; Forgot password sends the link, which in dev is in `docker logs fss-lms-api-1` (the `DEV MAIL` line), and you open it as `http://localhost:3200/reset-password?token=...`; Sign out; Change password on `/home`. Use a phone-size window to check 360px.
