# Handoff: M4 nightly fee integrity check

- **Milestone:** M4 (deferred fee items; RULES R4.6, DB-ARCHITECTURE 6.7)
- **Branch:** feature/m4-fees
- **Feature flag:** module `fees` (schools without it are skipped)
- **Goal (one line):** every night the system re-adds every challan and payment, and tells the school and us if anything does not match.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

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
