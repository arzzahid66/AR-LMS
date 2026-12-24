# Handoff: M4 nightly fee integrity check

- **Milestone:** M4 (deferred fee items; RULES R4.6, DB-ARCHITECTURE 6.7)
- **Branch:** feature/m4-fees
- **Feature flag:** module `fees` (schools without it are skipped)
- **Goal (one line):** every night the system re-adds every challan and payment, and tells the school and us if anything does not match.
- **Status:** backend ☑ · security ☑ · frontend ☑ · pwa-mobile ☑ · qa ☑ · owner ☐

## Scope (lead, 2026-12-24)
1. **The check**, per school, in the school's own tenant context as `fss_app` (never owner, never `fss_platform`):
   - challan total = sum of its lines; allocated is within 0..total, so balance = total − allocations is never negative; a void challan has nothing allocated;
   - payment amount = sum of its allocations; a reversal mirrors the original exactly, and one payment has at most one reversal;
   - a discount line matches its approved adjustment; a previous-balance line is a printed snapshot and is never counted as owed twice.
   - Take the definitions from the existing code and DB triggers, not from this list. If they differ, say so here. Read-only on the ledger: it **never repairs** anything.
2. **Result stored** per school and run: started, finished, challans and payments checked, status (ok / mismatch / failed), and one row per mismatch (kind, record, expected, found). New tables follow the AGENTS.md tenant-table rules and join the leak test. `fss_app` cannot edit or delete findings.
3. **Runs nightly** (default 02:00 Asia/Karachi) in a separate worker process, plus a CLI command for one school or all. One failing school does not stop the others and is recorded as `failed`. Two runs at once for a school do not double up. A night missed because the worker was down must show as "last checked", never as OK.
   - PLAN names Redis + Arq. Read their current docs first (RULES R10.5). If Arq is no longer a sound choice, stop and tell the lead; don't switch.
   - Add a `worker` service to the local compose file. Never read or write `.env*`; list any new variable here with a safe default.
4. **Alerts, in-app only for now:** school API for the latest result and its mismatches, readable only by people who see the whole school's fees (propose the permission; a branch-scoped user must not learn of another branch's record). Super Admin API: latest status per school, with counts only, no student or payment data (RULES R9; minimal column grants for `fss_platform`). Log one structured error line per mismatch run, no personal data.
5. **Size:** 1,500 students with a year of challans finishes in a few seconds without blocking fee collection; no long locks.

**Tests must prove detection:** plant each kind of mismatch (as owner, with the triggers off, test DB only) and see it found; a clean school gives zero findings; a payment, reversal or generation running during the check never gives a false alarm; isolation between schools; module off; failed school; double run.

**Screens (frontend step):** a banner on the fees home and dashboard only when something is wrong or the last good check is older than 48 hours, a small "Last checked" line, a findings page linking to each challan; a status column in the Super Admin schools list.

**Out of scope:** email, SMS or push alerts, automatic repair, a "run now" button, other jobs.

## Backend

**Verdict: done, ready for security.** API suite (4 shards): 219 passed, 2 skipped (no Pango on Windows), 0 failed. ruff, format, mypy, client check, web `tsc` clean. Not run against the dev stack.

**Lead first:** apply migration `0015` to dev (`make migrate`), then `make dev` (rebuilds with `arq`, adds `worker`). Until then the reloaded platform service fails on the schools list.

**Changed** (`apps/api` unless noted)
- `migrations/versions/0015_fee_integrity.py`: `fee_integrity_runs`, `fee_integrity_findings` (RLS forced, composite FKs; fss_app SELECT/INSERT only), `fee_check_school_ids()`.
- `app/modules/fees/integrity.py` (check + school API), `app/worker.py`, `scripts/fee_check.py`, `app/platform/schools.py`, `app/core/{config,tenancy}.py`.
- `infra/docker-compose.yml` (`worker`), `Makefile` (`make fee-check`), deps `arq 0.28.0`, `tzdata`, openapi + TS clients.
- New variables, worker only, safe defaults: `REDIS_URL` (`redis://localhost:6379/0`; compose sets redis), `FEE_CHECK_HOUR` (2, Asia/Karachi).

**Rules as built** (from the triggers, where they differ from Scope)
- Also checked: an allocation to another student's challan, or with the wrong sign.
- Previous balance: the amount at issue cannot be recomputed later; checks same student, earlier month, 0..source total.
- Discount line: discount approved (or ended after approval), right student/head/month/amount. The school limit is not re-checked.
- One REPEATABLE READ snapshot, no row locks; advisory lock per school. A second concurrent run records nothing (`busy`).

**API**
- `GET /api/v1/fees/integrity?page&page_size` (`getFeeCheck`): `fees` module + `fees.view` on an **all-branches** assignment (no new permission). Returns `latest`, `last_completed` (null = never), `stale` (>48 h or never), `findings[]` of `last_completed`, `total`. Finding: `kind`, `challan_id`/`challan_no` or `payment_id`/`receipt_no`, `expected`, `found` (paisa; a count for `reversed_twice`).
- Platform `listSchools` / `getSchool`: `fee_check` (null = fees off): `status` never/ok/mismatch/failed, `last_checked_at`, `stale`, `mismatch_count`, `challans_checked`, `payments_checked`.

**Run:** `make fee-check`, or `cd apps/api && uv run python -m scripts.fee_check --school al-noor.localhost` (exit 1 on mismatch/failed). Tests: `tests/test_fees_integrity.py`, plus one in `test_tenant_isolation.py`. No seed data; never plant mismatches in dev.

**Size** (18,000 challans, 16,560 payments, test DB): clean 0.9-1.0 s; all 18,000 wrong about 4 s.

**Frontend**
- Banner when `stale` or `last_completed.status == "mismatch"`; `last_completed` null means "not checked yet", never OK. "Last checked" = `last_completed.finished_at`.
- Call only for whole-school fee viewers (403 otherwise: show nothing). Findings page: translated label per `kind`, link to challan or receipt. Super Admin column from `fee_check`.

**Security, please look at**
- `fee_check_school_ids()`: SECURITY DEFINER, lets fss_app list every school id (RLS alone hides them); added to the leak-test allow-list.
- fss_app can INSERT results, so a compromised API could record a false "ok" (it cannot edit or delete).
- Findings have the `audit_stamp` trigger but no `audit_log` copy (3x slower on a mass mismatch).

**Known gaps**
- **Arq is in maintenance-only mode** (python-arq/arq#510: security fixes only) and pins `redis<6` (5.3.1). Kept: one cron job, only `app/worker.py` touches it. Owner/lead to confirm.
- A missed night is not caught up (school goes stale after 48 h). Nothing alerts if the worker stays down, beyond that banner and column.
- A mass mismatch holds key locks on those challans for the ~4 s write, which can delay a payment on them.
- Results are kept forever (no pruning). ERD and DB-ARCHITECTURE not updated (lead). Linux image with the worker not built here; the worker was booted locally on a throwaway Redis.

## Security

**Verdict: PASS** (no critical/high). S1-S4 are medium: fix them in this slice, before QA; `0015` is not on dev yet, so it can still be amended. (R) = reproduced on the test DB, (C) = code reading only.

**Decision on `fee_check_school_ids()`: APPROVED.** Ids only, search_path pinned, no PUBLIC or `fss_platform` execute. It adds bulk listing of schools to a compromised API, but not a new way in: `resolve_tenant(host)` already gives any known host's id, and fss_app sets its own tenant context (R). Narrower: a `fss_worker` role holding this EXECUTE and the only INSERT on results (S7).

**Findings**
- **S1 medium (R), a wrong ledger passes as OK.** `integrity.py:72,106,111`. Owner: fss-backend.
  - Payment deleted with its allocations by the owner role: `ok`. The money is gone and the challan is owed again.
  - Payment row gone, allocation left (foreign key missing, e.g. after a restore): `ok`, and the challan still shows **paid**. The inner joins drop the row. Same for a discount line whose discount is gone.
  - Fix: `number_sequences` `receipt` / `challan` value must equal the row counts (they matched in the probe: 4/4, 6/6; 4/3 after the delete), as a run-level finding with no record id; LEFT JOIN and report orphans. Add plants for each.
- **S2 medium (R), one forged row hides every later mismatch.** `0015_fee_integrity.py:44`, `integrity.py:162,344`, `platform/schools.py:165`. fss_app chooses `started_at` / `finished_at`. A row dated 2036 with `ok` kept the school API and the platform on ok, not stale, after a real run found a mismatch. Fix: a BEFORE INSERT trigger stamps `started_at = now()`, `finished_at = clock_timestamp()` for fss_app (as `payment_guard` does). A forged ok then lasts at most until the next run. Owner: fss-backend.
- **S3 medium (R), whoever can write to Redis runs code in the worker.** `worker.py:47`. Arq unpickles jobs; a planted job ran my code. The worker holds the fss_app login. Local Redis has no password but binds to 127.0.0.1. Fix: JSON `job_serializer` / `job_deserializer` (blocked the same payload; confirm the cron job still completes). Production: Redis on a private network with a password. Owner: fss-backend; production part: lead.
- **S4 medium (R), writing findings collides with the fee desk.** `integrity.py:231,260`. A payment waited for as long as the findings were uncommitted; voiding a mismatched challan during the check turned the run into `failed`, so the mismatch was lost and `last_completed` stayed `ok`. A deadlock with a multi-challan payment also looks possible (C). Fix: store at most about 1,000 findings (keep the true `mismatch_count`; the API `total` must then count stored rows) and retry once on a serialization failure or deadlock. Owner: fss-backend.
- **S5 low (R), "ok then failed" looks healthy for up to 48 h.** The banner rule above ignores `latest.status = failed`. Fix: show "last check failed" whenever `latest` is failed; in the platform column, `stale` must win over `ok`. Owner: fss-frontend.
- **S6 low.** A discount approved after its challan was issued passes (R); compare the times with a few minutes' tolerance, as generation and approval can overlap. CLI exits 0 on `busy` / `off` (C, `fee_check.py:60`). The 1 h job limit cancels in id order, so the same last schools would be missed every night; they show as stale (C). Owner: fss-backend.
- **S7 low, before the first live school.** The `fss_worker` role above; fss_app then only reads results. Owner: lead to schedule.

**Limits to accept:** an edit that changes a payment and its allocation together passes (R). This check proves the ledger adds up, not that nobody altered it; `audit_log` is the evidence for that. Don't word the UI as "no tampering".

**Checked, no finding**
- PgBouncer, transaction mode, pool of 1, checks of two schools mixed with plain connections: no tenant, user, timeout, isolation level or advisory lock carried over (R).
- `GET /fees/integrity`: 403 for global teacher + branch accountant, an accountant on each branch separately, and a parent; 401 for a school A token on B's host and for no token (R). Module off gives 403 (existing test, not rerun).
- Platform: SELECT on seven count/status columns, nothing on findings (grants read from the catalog). RLS forced, composite FKs, SELECT/INSERT only for fss_app.
- Payments, reversals and generation during a check use one snapshot, so no false mismatch (C + existing test). Module off and `busy` record nothing. Logs carry ids, kinds and counts only (C).
- Worker gets the app role only, no JWT secret, no open port (C). `.env` is git-ignored.
- Dependencies: OSV lists nothing for arq, hiredis or tzdata; the redis advisories were fixed by 4.5.4, we lock 5.3.1. **Arq in maintenance-only mode is acceptable** for one cron job, with S3 done; review before adding more jobs.

**Tests:** 12 throwaway probes, all ran to completion; the API suite was not rerun. Probe database and containers removed.

## Backend (fix S1-S4, S6)

**Verdict: fixed, ready for QA.** API suite (4 shards): 234 passed, 2 skipped (PDF, no Pango), 0 failed. ruff, format, mypy, client check clean. Web `tsc` fails on the frontend's in-progress `lib/fee-desk/check.test.ts:9` (`truncated` is now required in the type); not edited by me.

**Lead:** apply `0016` to dev (`make migrate`), then restart `worker`. On dev before that, a run with a school-wide finding ends as `failed`. Dev counters match the rows today (read-only check: 0 schools differ).

- **S1:** counters compared with rows; orphans reported; `0016` lets a finding name no record. A gap could arise in one place: generation took a challan number and then skipped the student (`ON CONFLICT`); it now hands the number back (`challans.py`). Rollbacks undo the counter; receipts have no skip path; counters are per school; no fee rows predate them. A school that already had such a gap would show it every night (none on dev).
- **S2:** `0016` trigger stamps `started_at` / `finished_at` for fss_app (`finished_at` = `clock_timestamp()` when the checks ended).
- **S3:** JSON job serializer. Throwaway Redis, real `WorkerSettings` cron job: completed `{'ok': 1}`; a planted pickle job failed to deserialize and ran nothing.
- **S4:** 1,000 findings stored, true `mismatch_count` kept; one retry on serialization failure / deadlock. Reads stay in one REPEATABLE READ snapshot; the result is written in a second, read-committed transaction, so a void cannot fail it.
- **S6:** discount approved >5 min after its challan is a `discount_line`. CLI exit 3 = not checked (`busy`, or `--school` with fees off). Schools are checked in random order.

**API changes (additive)** on `GET /fees/integrity`: new `truncated` (bool); `total` now counts stored findings (<= 1000, `latest`/`last_completed.mismatch_count` is the true number). A finding may have `challan_id` and `payment_id` both null (show no link). New `kind`s: `receipt_count`, `challan_count` (expected = numbers issued, found = rows; counts, not paisa), `orphan_allocation` (expected 0; links the surviving challan or receipt, or neither), `orphan_line` (expected 0; no link). `previous_balance` may also have no link.

**Large school:** clean 0.9-2.1 s; all 18,000 wrong 1.5-2.4 s. S5 is frontend's, S7 deferred.

## Frontend

**Verdict: done, ready for pwa-mobile.** S5 and the S1/S4 API changes (new kinds, `truncated`) are handled, on the regenerated client.

**Lead first:** delete the empty stray file `apps/web/e2e-api/02-platform-ui.spec.ts.probe` (made by mistake; `rm` is denied to agents).

**Screens** (flag: module `fees`; API mode only)
- `/home` (this is the admin / principal dashboard with the real API; the mock `/admin` dashboard is unchanged): warning banner only.
- `/admin/fees`: banner + "Last checked" line. New `/admin/fees/check`: findings, challan / receipt links, "Showing the first N of M".
- Banner when: mismatch, latest run failed, or stale / never. "Records add up" only for a recent, clean, finished check.
- Whole-school `fees.view` only (admin, principal, accountant). On 403 / fees off: nothing shown; `/check` goes back to `/admin/fees`. API down: a small "could not be loaded" line on the fees pages, nothing on `/home`.
- Super Admin schools list (column / card line) and school detail (card): Fees off, Not checked yet, OK, Out of date (wins over OK), Problems: N, Check failed (red).

**Files** (`apps/web`): `components/fee-desk/{check,check-page}.tsx`, `lib/fee-desk/check.ts`, `lib/platform/fee-check.ts`, `components/platform/{fee-check-badge,api-schools,api-school-detail}.tsx`, `app/home/page.tsx`, `components/fee-desk/overview-page.tsx`, `app/(admin)/admin/fees/check/page.tsx`, `messages/en.ts`; tests `lib/**/*check*.test.ts`, `components/fee-desk/check-render.test.ts`, `e2e-api/24-fee-check-api.spec.ts`, `02-platform-ui.spec.ts`.

**Tests**
- eslint, tsc clean; vitest 162 passed, 0 failed (mismatch, failed, stale, never, 403, API down, unknown kind: mocked answers).
- Mock e2e `admin.spec platform.spec`: 42 passed (first try did not build, "Failed to type check", while the API client was being regenerated).
- API e2e: `02-platform-ui` 15 passed, 1 skipped; `03-platform-mobile` 1 passed; `24-fee-check` 2 passed; `16-fees-mobile` 6 passed; `20-fee-screens-mobile` 10 passed in a run cut by my 10-minute limit.
- Failures on the way: a 43px "Details" link (fixed); `16` "lost and slow saves" once (passed on rerun); `02` 2FA login once ("code already used", passed alone).
- After the last edit: lint, tsc, vitest, mock e2e, `02`, `03`, `24` rerun. `16` and `20` were not rerun after it (findings page only).

**Open locally:** `make dev`, `pnpm dev`; `/login?school=al-noor`, `admin` or `principal`, password `fss-dev-pass-2026` (`accountant-main` sees nothing). Console: `platform.localhost:3000/platform/schools`, `super@fss.localhost` (seed password + TOTP). city-grammar has fees off.

**pwa-mobile, check at 360px:** `/home` and `/admin/fees` with the banner (it is tall and pushes "Collect fee" down; when the latest run failed during a mismatch, that sentence shows in banner and line), `/admin/fees/check` with long numbers, platform list cards. Dev data is "ok", so the banner needs a mocked answer (`check-render.test.ts`) or waits until the check is 48 h old. I checked the three school screens at 360 with a mocked mismatch: no overflow, no target under 44px.

## Security (re-check of 7e01ac9 and 894b7a0)

**Verdict: PASS.** S1-S6 closed, S7 still planned before the first live school. No critical, high or medium left. (R) = reproduced on the test DB, (C) = code reading only.

**Fixed**
- S1 (R): deleted payment, orphan allocation and orphan discount line now give `mismatch`. S2 (R): a run dated 2036 by fss_app is stamped with the real time and no longer hides the next result.
- S3 (R): the same pickle payload ran nothing. The cron job completing with JSON is the backend's result; I did not repeat it.
- S4 (R): a void during the check no longer loses the mismatch; 40001 / 40P01 retried once with one new row, other errors not retried; cap gives stored 3, `truncated`, true count 7 (cap lowered to 3 for the probe). A payment can still wait on the write, now at most 1,000 rows.
- S5 (C): a failed or stale check never reads as OK, in banner, line or badge. S6 (R): a discount approved 9 days late is found. CLI exit codes (C).

**New code**
- Challan number handed back (R): the counter row stays locked from taking the number to commit, so nobody else can see or take it, and a rollback undoes both. Skipped student: 3 numbers, 3 distinct challans, no gap. Voids keep their row and number. No savepoint is used here (C).
- False alarms (R): 16 checks during parallel generation, payments, reversals and voids were all `ok`; counters equal to rows at the end (17/17, 28/28).
- Two transactions (R): the school lock covers both; a second check between read and write got `busy`, and one result was stored. The run is dated from before the snapshot, so it never claims to be newer than what it read (C).
- 5-minute tolerance (C): approval is dated at its transaction start, so a false alarm needs a generation running over 5 minutes with an approval in between. Not realistic.
- Web (C): 403 / module off hides banner, line and page; the API decides, not the page. Links open the existing guarded challan / receipt pages. Badge and school detail use status, times and counts only. No text claims records were not altered.

**Low, need not hold the slice**
- **R1 (R):** `integrity.py` `_check` keeps one connection open while `_read` opens a second. With a PgBouncer pool of 1 the check hung (stopped after 25 s). The default pool is fine; keep `DEFAULT_POOL_SIZE` well above the number of parallel checks if tuned. Owner: lead (production settings).
- **R2 (C):** a counter gap, once real, is reported every night with no way to mark it explained, so people may learn to ignore the banner. Owner: lead, later slice.
- **R3:** the dev `worker` went `unhealthy` for a short time while my probes loaded the machine: `arq --check` took over the 10 s timeout. It recovered by itself. Consider 30 s. Owner: fss-backend.

**Still a limit:** changing a payment and its allocation together passes (R), as does deleting a row and lowering the counter (C). `audit_log` is the evidence for those.

**Tests:** 12 earlier probes and 5 new ones completed; API and web suites and browser tests not rerun. My database and containers are removed.

## PWA / Mobile
**Verdict: PASS** for this slice, with one failing test outside it (below). Checked 360x800, 360x640, 390x844, 768, 1280 with mocked answers (mismatch, mismatch + failed, failed, stale, never, ok); nothing planted in dev.
- **No side scroll, no target under 44px, no page errors** on `/home`, `/admin/fees`, `/admin/fees/check` (long challan and receipt numbers, Rs 1,234,567,890.50, unknown kind, no link, "first 1000 of 1200"), platform list cards / table and school detail.
- **Changed** (`apps/web`, layout only):
  - The banner now sits below the task buttons on `/admin/fees` and below the card on `/home`. "Collect fee" stays at 190px in every state, also when the check answers 3 s late, so nothing under the thumb moves. Content below the banner still shifts when it arrives.
  - On phones the banner drops its long "what to do" sentence (144-188px tall). The findings page shows it, now also for failed and stale checks.
  - No "Last checked" line while the banner shows: it repeated the date and "did not finish". `check-render.test.ts` updated to match.
- **Screen reader:** the banner is a region named by its heading; it arrives without moving focus. It is not announced as a live region, on purpose.
- **Screens:** `docs/handoffs/screens/m4-fees-integrity/`.
- **Run:** eslint, tsc clean; vitest 162 passed, 0 failed. `PORT=3210 pnpm --filter web e2e:api` 24, 16, 20, 02: 31 passed, 1 failed, 1 skipped (02, API down), 1 not run. Spec 24 2/2, 16 6/6, 02 15 passed. The not-run test (20, receipt) passed on its own.
- **Failing: spec 20 "no connection: void, reverse, setup and generate"**, 3 runs of 3 (240 s time-out). The trace shows the fee name box on `/admin/fees/setup` taking about 150 s to be reachable. That screen is not part of this slice and I did not change it; it passed in about 30 s earlier.
- **Cause (likely):** test data in city-grammar has grown to 111 fee heads and 140 classes, and the page renders a form for every class, closed ones too.
- **Send to fss-frontend (not blocking this slice):** `setup-page.tsx` should render a class's fee form only when it is opened. A real school is far smaller, but cheap phones will feel a large one.
- **For QA:** that test and others on the setup page need the fix above or a clean dev database. The stray `02-platform-ui.spec.ts.probe` is still there.
- **Not tested:** a real phone or screen reader, and the screens against a real mismatch.
- **Dev data:** the specs added their usual rows (02: one school, plan and flag); city-grammar fees left off; al-noor only read.

## Frontend (setup page speed)
- Cause (measured, API under 0.15 s): city-grammar (140 classes, 111 heads) rendered a form in every closed class: 11.9 MB HTML, 16,349 fields. Fix: `components/fee-desk/class-fees.tsx` builds a class's fees on first open and keeps them (typed input survives closing).
- city-grammar before -> after: HTML 11.94 -> 0.62 MB; hydrated 2.2 -> 1.2 s; on a 4x slower CPU "Fee head name" was not reachable in 200 s -> 1.1 s. al-noor: 0.8 -> 0.7 s hydrated.
- vitest 163 passed, eslint and tsc clean; API e2e `15`, `16`, `17`, `20`, `21`: 61 passed, 0 failed (includes the "no connection" test). Head edit forms left as they are.

## QA
**Verdict: READY FOR OWNER** (2026-12-25, HEAD ee10a65). No blocking bugs.
- Static: ruff, format, mypy (96 files), eslint, tsc, API client check pass; vitest 163 passed.
- API pytest (4 shards, throwaway DB): 22 + 32 + 48 + 132 = 234 passed, 2 skipped. Mock e2e: 89 passed. API e2e: 200 passed, 3 skipped (lockout, two API-down specs), 0 failed.
- New spec `apps/web/e2e-api/25-fee-setup-api.spec.ts`: 3 passed. First run 2 passed, 1 failed: my own wrong selector (field errors are not `role=alert`).
- Detection (separate test DB, real CLI, real school and Super Admin APIs): wrong total, over-paid, deleted payment, orphan allocation, late-approved discount gave exactly 6 findings with the right challan and paisa; a second school got only its own 1; paging and bad page values OK; clean run returned to ok, 0.
- Failed run (SELECT revoked): latest=failed, never shown as OK. 3 days old: stale=true. No runs: "never", stale.
- Scheduled run: a throwaway worker with its own Redis and FEE_CHECK_HOUR=0 ran by itself at 00:00:00 Asia/Karachi, result {'mismatch': 2}, visible in both APIs. Dev worker untouched.
- No false alarm: `make fee-check` on dev after the e2e runs: exit 0, every school with fees on ok, 0 mismatches (dev holds 1165 challans, 575 payments incl. 163 reversals, 59 voids, 239 discounts).
- Roles: admin, principal, whole-school accountant 200; branch accountant, teacher, parent 403; other school's token 401; module off 403, platform `fee_check` null, CLI exit 3.
- Screens at 360px and desktop with real bad states (mismatch, failed, stale, never, ok): banner, line, findings page, challan link, Super Admin list and detail. Wording is clear and accuses nobody.
- Setup page: closed class has no inputs; Enter/Space; typed value survives close; late script; wrong amount; offline; double click; head and class counts unchanged.

Bugs / notes (none blocking):
- Low, not reproduced (frontend): challan page showed "Something went wrong" once (`auth unavailable`) while the PC was running all API shards; reload worked.
- Low, wording (frontend): a late-approved discount reads "The approved discount gives Rs 0"; adding "on the day this challan was made" would be clearer.
- A payment deleted together with its allocations shows only as "Receipt count does not match", with no record to open (by design).
- Security R1, R2 stay open as recorded above.
- Not tested: the dev worker's own 02:00 run, real phones, a run that dies half-way (killed process), more than 1000 findings by hand.

**How to try (owner):** Web ko API mode mein chalayein, `http://al-noor.localhost:<port>/login`, test login `admin` (password `apps/api/scripts/seed_dev.py` mein). Fees kholein: "Last checked ... all fee records add up" nazar aana chahiye, "Details" dabayein. Raat ki check se pehle dekhna ho to `make fee-check` chalayein. Super Admin: `platform.localhost` -> Schools -> "Fee check" column.
