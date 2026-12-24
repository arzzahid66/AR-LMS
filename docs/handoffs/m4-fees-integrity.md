# Handoff: M4 nightly fee integrity check

- **Milestone:** M4 (deferred fee items; RULES R4.6, DB-ARCHITECTURE 6.7)
- **Branch:** feature/m4-fees
- **Feature flag:** module `fees` (schools without it are skipped)
- **Goal (one line):** every night the system re-adds every challan and payment, and tells the school and us if anything does not match.
- **Status:** backend ☑ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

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
