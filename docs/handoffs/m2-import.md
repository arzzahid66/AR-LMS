# Handoff: M2 student CSV import + duplicate review

- **Milestone:** M2 (deferred items; definition of done: "pilot school's real data imported")
- **Branch:** feature/m2-import (stacked on feature/m4-fees)
- **Feature flag:** module `students`
- **Goal (one line):** the school office uploads one file and gets its students, guardians, families and enrolments, after seeing every problem first.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-25)
1. **Template:** a downloadable CSV with fixed headers and one example row: admission no, first/last name, gender, date of birth, admitted on, class, section, roll no, guardian name, relation, phone, CNIC, family no, address. Use the existing create-student fields and rules; required columns = what that form requires.
2. **Upload + check** for one branch and one session: at most 2,000 rows and 2 MB, UTF-8 with or without BOM (Excel). Dates `YYYY-MM-DD` and `DD/MM/YYYY` only, never guessed otherwise. Nothing reaches the student tables yet. Result: totals, and per row ready / error / possible duplicate, with the column and a plain reason. Unknown class or section is an error, never created silently.
3. **Duplicates, inside this school only (RULES: never across schools, names are never unique):**
   - admission no already used in the school, or twice in the file: error;
   - possible duplicate (same name + date of birth, or same first name + guardian phone or CNIC), against the school and within the file: a person decides per row "skip" or "import as a new student". Nothing is merged or overwritten.
   - A match in a branch the user may not see is reported without any detail of that student.
4. **Families:** same family no or same guardian CNIC joins the family (existing or in the file). The same phone alone only suggests it; a person decides.
5. **Import:** all accepted rows in one transaction, with the same rules as the normal form and the user's own name in the audit. Pressing twice or losing the connection never imports twice. If the data changed since the check (admission no taken, section closed), nothing is imported and the row says why.
6. **Personal data:** the uploaded rows live in tenant tables (RLS, leak test) only until the import is finished or discarded, then the row data is cleared; abandoned uploads are cleared after 7 days. The file itself is not kept, and row values never go to logs.
7. Permission: the one that creates students, branch-scoped. 2,000 rows check and import within about 10 s each without blocking other users.

**Out of scope:** Excel files, updating existing students, photos, staff import, parent logins, fees import, column mapping by hand.

**Screens (frontend step):** Students → Import: download the template, upload, the check result with filters (errors, duplicates, ready), decisions, download the error rows as CSV, import, summary.

## Backend
**Verdict:** READY FOR SECURITY. Full API suite in 4 shards: 250 passed, 2 skipped (PDF, no Pango on Windows), 0 failed; ruff, format, mypy clean. Lead: apply migration 0017 to the dev DB and restart `worker` (new cron).

**Files:** `migrations/versions/0017_student_imports.py`; `modules/students/imports.py` (API, bulk write, cleanup), `import_check.py` (parse, rules, duplicates, families); `core/csvfile.py` (CSV safety + off-loop, moved from fees reports); `people.py`/`common.py` (shared INSERTs, bulk `free_numbers`); `worker.py` (cron 02:30); `core/db.py` (`hide_parameters=True`, app-wide); `openapi.json` + TS client; `tests/test_student_import.py`.

**Table:** `student_imports` (RLS forced, composite FKs, stamped, NOT in audit_log; rows NULL once not `checked`, by CHECK; one `imported` per file hash per school).

**API** (`/api/v1/students/imports`, permission `students.manage` in the import's branch, else 404; module `students`; `no-store`):
- `GET /template.csv`; `GET ""` (latest 20); `GET /{id}` (check recomputed); `GET /{id}/errors.csv`; `DELETE /{id}` (discard)
- `POST ?branch_id&session_id`: body = the CSV bytes (not multipart). 413 > 2 MB (enforced while reading), 408 > 30 s, 422 bad file, 409 file already imported. Replaces the caller's open upload for that branch + session.
- `PUT /{id}/decisions` `{decisions:[{row_no, duplicate?: "skip"|"new"|null, join_family?: bool|null}]}`
- `POST /{id}/run` `{token}`: all or nothing. 409 if anything shown has changed (GET again: the row says why), a duplicate is undecided, or nothing to import. Repeat calls return the same summary.

**Frontend:** Students -> Import. Next server actions cap bodies at 1 MB by default: use a route handler or raise `bodySizeLimit`; check 2 MB in the browser; send the bytes unchanged. Filter `rows` by `status`; translate by `issues[].code` + `column`. Show `matches` (`visible:false` = no details), `family.suggestion` + join choice. Every duplicate needs a decision. Offer "download error rows" BEFORE import (rows are cleared after). Always send the latest `token`. Tell users: keep phone/CNIC dashes (Excel drops leading zeros), dates `YYYY-MM-DD` or `DD/MM/YYYY`.

**Assumptions:** phone/CNIC/relation rules = web form; guardian name splits at first space; class + section both or neither; any session of the school may be chosen; one guardian per row; duplicates list capped at 10 per row; a family number not yet in the school is kept as that new family's number.

**Security, look at:** branch user learns that a hidden student/family matches (and can probe by name + phone / CNIC); body is read inside the request transaction (30 s cap); no rate limit; Postgres server log DETAIL and backups/WAL can still hold values; worker reuses `fee_check_school_ids()`; bulk path re-states capacity/roll/family-visibility rules of `people.py`.

**Known gaps:** not exercised through PgBouncer or a browser; no feature flag of its own (module `students` only); `students_cap` is not enforced (by the form either); XLSX, updates, 2nd guardian out of scope.

**Test:** `make test-api`; alone: `pytest tests/test_student_import.py`. 2,000 rows (PC shared): check 0.4-1.1 s; import 4.7-8.6 s usually, one 14.5 s outlier under load; longest event-loop stall 0.15 s.

## Frontend
**Verdict:** queue answers (429/503) handled; READY FOR SECURITY + QA. vitest 183/183 (30 files), eslint 0, tsc 0. **Spec 27 NOT run after this change: left to QA** (QA's :3210 server runs from the same `.next`, so no build).

**Screens** (API mode; `students.manage`; flag: module `students`, no own flag): Students -> "Import from a file" -> `/admin/students/import` (help, template, upload, earlier uploads: Continue / Discard) and `/admin/students/import/[id]` (totals, filters + "To decide", 25 rows a page, decisions, family question, error CSV, confirm, summary).

**Files:** `app/(admin)/admin/students/import/**` (2 pages; route handlers `upload`, `template`, `[id]/errors`); `components/students/import-{pages,upload,check,bits}.tsx`; `lib/students/import{,-actions,-route,.test}.ts`; button in `students-page.tsx`; `imp.*` in `messages/en.ts`; `e2e-api/27-student-import-api.spec.ts`.

**After backend fix S1-S11:** reasons `name_family` and `hidden` (no second line); issue codes `family_too_big`, `too_many_guardians`, `cnic_name`; upload messages for long cell, ended year, 429 (hour / day), 413; run 409 for an ended year; unknown row 422; picker offers only the current or a not-ended year; `other_branch_matches_limited` shows an "ask the head office" note (unit test only, not triggered in e2e).
**Spec 27** signs in as a new office user each run (20 uploads/hour limit unchanged). The mobile agent's changes are kept; its phone test passes.

**Open locally:** `API_URL=http://127.0.0.1:8000` web, `/login?school=city-grammar`, `admin` / `fss-dev-pass-2026` (not al-noor).

**Security, look at:** upload is a route handler: `Sec-Fetch-Site` same-origin/none, `Origin` host = `Host`, `Content-Type: text/csv` exactly, 2 MB cap while reading, token from httpOnly cookies. Download routes follow the fee CSV route. Report is cut down to the shown fields before it reaches the browser.

**Behaviour:** choices auto-save one request at a time; unsaved ones stay on screen, retry on "online" or "Save now", and block Import. A 409 re-reads the check, says nothing was imported and marks the changed lines. A lost answer on Import offers "Check what happened".

**Assumptions:** column names shown as in the file (not translated); no "skip all duplicates"; family answer defaults to "keep separate"; branch + year lists also need `branches.view` + `sessions.view` (else a plain message); discarded/expired uploads are not listed; unsaved choices are kept in memory only (browser warns on reload/close, not on in-app links).

**Not tested:** a 2,000-row report in a browser (only paging logic, unit test); real Excel files; real phone; "lost answer" on Import itself; slow network. A 1.5 MB body did pass proxy + route to the API (spec 27).

**fss-pwa-mobile, check:** at 360px a long check (scroll, filter chips, pager, radios), the sticky "not saved" banner, file picker on Android (accept `.csv`), CSV downloads in the installed PWA, confirm panel. Weight: each saved choice returns the whole check (with 2,000 rows likely several hundred KB).

**Note:** one tool call (reading Next docs after a wildcard `cd`) was refused by the permission check and was not retried; body-limit docs were therefore not read, behaviour was tested instead.

**Queue change (after S12):** 429 "too many import requests" and 503 "busy" have their own messages (upload-limit 429 unchanged) on page load (retry link), decisions (choices kept, "Save now"), upload, Import (confirmation stays open; "this try did not start and imported nothing"), check again, discard, downloads. API call timeouts 90 s, Import 150 s, browser upload 150 s. Every 413 = "too large".
**Upload route:** 401 without a session cookie before reading; own 30 s read limit (408), unit-tested with a stream. Whether Next's proxy buffers a slow body before the handler runs is not verified.
**Download links** no longer have `download`, so a failure returns to the page with a message instead of being saved as a file.
**QA, please check:** spec 27 (both downloads especially); no spec or manual run has produced a real 429/503 on screen.

## Security
**Verdict: BLOCK** (fss-backend: S1, S2, S3 are high; fix S4-S7 in the same pass). No cross-school leak found. Reviewed 820f948 on a private DB behind a throwaway PgBouncer (transaction mode, default pool 20). `[R]` = reproduced, `[C]` = only read in the code.

**Must fix**
- **S1 high [R] One school's slow uploads stop every school** (`imports.py:388`, `_read_file`). The body is read inside the request transaction, so each slow client holds a pooled DB connection for up to 30 s. 25 uploads at 1 byte/s: another school's simple list went from 0.3 s to **60 s**; repeating it is a permanent outage. Fix: read the whole body (size + time limit) before any DB dependency opens (module guard included), after checking the token's signature and expiry without the DB; keep the DB checks after it.
- **S2 high [R] One family for the whole file: links grow as rows x guardians** (`imports.py:640-678`). The same `family_no` (`N/A`, `-`) with different guardians, total time of run: 100 rows 13 s, 200 rows 93 s, 400 rows **310 s** (160,000 links), holding the school's admission locks throughout; 2,000 rows = 4 million links built in memory. It can happen by accident, and unrelated children get each other's parents. Fix: cap a family (e.g. 12 rows of the file, and 12 guardians including existing ones) as a row error; treat `-`, `N/A`, `0` as empty.
- **S3 high [R] One cell freezes the API for all schools** (`import_check.py:425-448`, `name_key`). `class`/`section` have no length limit, and NFC on long runs of combining marks is quadratic and holds the GIL, so `off_loop` does not help. One 120 KB cell: event loop frozen **4.7 s**; one `name_key` on 240 KB: 12.9 s; 2 MB holds many such cells, and it repeats per section. Fix: refuse any cell over 500 characters in `parse_file`, before any normalising; compute section keys once.
- **S4 medium [R] An import can block all later admissions** (`common.py:66`, 50 tries). After importing typed `STU-000001`..`STU-000060`, the normal form and a 1-row import answer 409 "could not allocate a number" every time (the rollback also resets the counter). Same code for typed `FAM-` numbers, which the form cannot work around. Fix: move the counter past the highest typed number of our own pattern (in the import and in `free_numbers`); test with 60+.
- **S5 medium [R] Same CNIC, different guardian: the second guardian is silently dropped** (`GuardianBook.find`, `import_check.py:313`). Two rows with a dummy CNIC `11111-1111111-1` and different guardian names and phones: both "ready", and the second child is linked to the first child's father only. Later that is the wrong parent login. Fix: same CNIC with a different name (in the file or against the school) = row error or an explicit decision; treat one repeated digit as no CNIC.
- **S6 medium [R] No upload limit, and probing of hidden branches.** A clerk of branch 1 uploaded one child's full name with 2,000 dates: the exact **birth date** of a branch 2 student came back in 0.9 s. First name + 2,000 phones found the parent's phone the same way; a CNIC alone answers "belongs to a family you cannot add to". Judgement: showing that a hidden match exists is acceptable (scope 3), bulk guessing is not. Smallest useful limit: (a) at most 10 uploads per user per hour and 30 per day, counted from `student_imports` (`created_by`, `created_at`; discarded rows count); (b) no `reason` on a hidden match; (c) refuse a file where the same full name has more than 5 different birth dates (without it, 3 uploads still find a birth date). Phone guessing is then held to 60,000 numbers a day by (a), which I accept.
- **S7 medium [R] Decisions for rows that do not exist are stored** (`imports.py:465-481`). `row_no` is unbounded and null decisions skip the check: each request added 2 MB to the jsonb (6 MB after three), without end. Fix: 422 for an unknown row; bound `row_no`.

**Low (fix or accept)**
- **S8 [R]** Heavy but legal files: 2,000 rows with one office phone against 5,000 families having it: check 12.5 s (sort per row, `:659`); one family of 2,000: 17.7 MB response, loop stall 0.95 s (`with_rows`). `_token` runs on the event loop in `run`. S2's cap fixes the second; sort once per phone. Waiting for the 2 `off_loop` threads also holds a DB connection [C].
- **S9 [R]** A row without birth date, phone and CNIC never counts as a possible duplicate: the same child imported twice from two slightly different files, even with the same `family_no`. Fix: also flag same first name in the same family; warn on rows that cannot be checked.
- **S10 [R]** Any session can be chosen (one ended in 2021 worked); the form only enrols in the current one. Lead: confirm, or allow current and future sessions only.
- **S11 [R/C]** `hide_parameters` hides SQLAlchemy's list, but asyncpg's own DataError text still quotes the value [R]; I found no import input that reaches it [C]. `purge_expired` stops at the first school that fails [C]: catch and log per school (id only).

**Checked, fine**
- Cross-school [R, backend tests through PgBouncer]: same file, names, CNIC and phone in two schools: no match, no "already imported"; the other school's import, branch and session ids: 404. RLS forced, composite FKs, hash index per school, leak test covers the table [C].
- Branch scope [R]: another branch's import 404 on every route. A colleague with `students.manage` in the same branch can open and run it (acceptable).
- Run [R]: 4 parallel presses by 2 users = 1 student; two files with the same child in parallel = one 409; import against 4 form admissions kept capacity 2 without deadlock; rights removed = 403; decision on a row that is no duplicate = 422 [C]. Capacity and roll rules match the form, except S10 [C].
- Personal data: rows and decisions NULL after import, discard and expiry, backed by the CHECK; a failed run rolls back and stays open until day 7. The students' audit rows carry the user who ran it, and `imported_at` = the students' `created_at` [R]. `no-store` set; messages carry no values [C]. The worker clears every school, suspended or fees off too [C].
- `errors.csv` and fee reports use the same formula guard, moved unchanged [C]. No new dependency.

**Runs:** import, tenant isolation and guards tests through PgBouncer: 47 passed, 0 failed. Own probes: 13.
**Re-check after the fix:** S1-S7 only.

## Backend (fix S1-S11)
**Verdict:** S1-S7, S9-S11 fixed with tests; S8 partly. No migration (0019 not needed); not committed. Full suite in 4 shards: 262 passed, 2 skipped (PDF, no Pango on Windows), 0 failed; ruff, format, mypy clean. 2,000 rows: check 1.2 s, import 8.4-10.2 s on the shared PC (one 18.6 s run under load).
- S1: `app/core/body.py`: token signature checked, then body read (size, 30 s) before any dependency; upload, decisions, run. Other routes read JSON before dependencies already (FastAPI), so hold no connection; they have no body cap (proxy job).
- S2: placeholders (`-`, `N/A`, `nil`, `0`, one-digit CNIC...) are empty; a family takes 12 file rows and 12 guardians. S3: cell over 500 = 422; section keys built once. S5: one CNIC, two names = row error.
- S4: `free_numbers` walks past any run of typed numbers, counter stays at the last one given (huge numbers move nothing); form, import, staff.
- S6: 20 uploads/hour, 60/day per user (counted in `student_imports`, advisory lock); no reason on hidden matches. No file is refused for common names (lead): for a branch user, a name with over 5 birth dates / phones / CNICs / family numbers in the file gets no hidden match found that way. S7: unknown row 422, bounded.
- S9: `name_family`. S10: current or not-ended session only. S11: cleanup per school; database errors in import writes log the SQLSTATE only.
- S8 left: one family per office phone sorted once, `with_rows` capped, token off loop. A check waiting for one of the 2 worker threads still holds its DB connection.
**For frontend** (all English texts; UI falls back to them for unknown issue codes):
- `matches[].reason` adds `name_family` (add `imp.match.name_family`, **tsc fails until then**) and `hidden` (existing `imp.match.hidden`: skip the second line).
- Issue codes: `family_too_big` (column family_no|cnic) "more than 12 rows of the file are in one family"; `too_many_guardians` (guardian_name) "the family would have more than 12 guardians"; `cnic_name` (cnic) "the school has another guardian name for this CNIC" / "this file gives different guardian names for this CNIC"; `family_conflict` (cnic) "points to more than one family".
- Upload 422: "row N: the COLUMN cell is longer than 500 characters"; "this session has ended: choose the current or a coming session" (also 409 on run). Session picker: hide ended ones.
- Upload 429: "too many uploads: at most 20 in an hour, try again later" (or "60 in a day"). Decisions 422 "row N is not in this file". 413 text: "the upload is too large: a file can be 2 MB at most". 500 "the import failed".
- New field `ImportReport.other_branch_matches_limited` (bool): if true, say "For common names, possible matches in other branches were not shown. Ask the head office to check." It depends on the file only, never on hidden students.

## PWA / Mobile
**Verdict: SEND BACK (fss-frontend)**: phone layout passes; the tree no longer builds since the S1-S11 API change.

**Send back to fss-frontend**
- tsc: 1 error, `import-check.tsx:384`: add `imp.match.name_family`. `next build` fails, so no spec can run now.
- Also do the rest of "For frontend" above (hidden reason, hide ended sessions), then rerun spec 27.
- For fss-qa: the new limit of 20 uploads per user per hour can turn repeated spec 27 runs into 429.

**Checked (before the backend fix)** at 360x640, 390x844, 768x1024, 1280x800: upload, result, confirm, summary, earlier uploads (retaken on a dev server after the fix, with an open upload: overflow 0, targets <44px 0).

**2,000-row file** (280 KB; 820 ready, 100 errors, 1,080 possible duplicates; city-grammar, 6x slower CPU, 1.6 Mbps, 150 ms)
- Upload to first result 7-9 s. Each saved choice: 687 KB raw, 33 KB on the wire; radio reacts in 0.2-0.3 s, saved in 2-4 s; 10 quick taps all saved in 5-7 s (2-3 requests).
- Filter 0.3-0.7 s, next page 0.5-0.7 s, 518 DOM nodes, heap 6-9 MB, worst long task 56 ms. No API change needed for weight.
- All 2,000-row uploads discarded, none imported.

**Fixed**
- Notice after a lost connection now scrolls into view; "Check what happened" while offline now answers "Still no answer" (`imp.lostStill`).
- Spec 27: new phone test (widths, lost connection before and after the import reaches the server).

**Runs**
- vitest 173/173, eslint 0, tsc 0 (before the backend fix). Spec 27 alone: 5/5.
- Specs 09, 10, 11, 27 together: 18 passed, 1 failed. The failure was my new test: not rerunnable (same first name and phone as the earlier run = possible duplicate).
- Fixed the test (run id in first names, waits for page content); eslint 0, **not rerun** (build fails). A rerun attempt: web server did not start (type check).
- Specs 09 and 11 use al-noor as already written; my test and measurements used city-grammar only.

**Not tested:** real phone, installed PWA CSV download, Android file picker, a stalled (silent) connection during Import.
Screens: `docs/handoffs/screens/m2-import/`

## Security (re-check of 7910c21)
**Verdict: BLOCK** (fss-backend: one high, S12; fix S6b in the same pass, S13 is one line). S1-S5 and S7 are closed, S6 half. Private DB (migrations to 0018) in fss-qa-testdb2 behind a throwaway PgBouncer, pool 20. `[R]` reproduced, `[C]` read.

**Must fix**
- **S12 high [R] Parallel import requests still stop every school** (`csvfile.off_loop`, `imports.py` `_stored(lock=True)`, `_limit_uploads`). This is the rest of S8, which I rated low without measuring; that was wrong. Each check waits for one of 2 threads, a row lock or the upload lock while holding its DB connection. 30 parallel requests by one user on one 2,000-row file; another school's list (normally 0.2 s) waited **15 s** (GET), **27 s** (PUT decisions), **16 s** (uploads). GET and PUT have no limit, so a loop keeps everybody out. Fix, before the DB opens, in the same route class: one import request at a time per user (from the token), at most about 4 for the whole process, others wait there without a connection; cover GET and DELETE too. Test like S1: 30 parallel GET and PUT, other school answers in under 2 s.
- **S6b medium [R] Guessing works the other way round** (`import_check.py`, `unshown`). The rule counts values per name, not names per value. A known phone, or a known CNIC, with 2,000 different first names in one file returned the hidden child's **first name**, flag false. Fix: also leave out hidden matches when one phone or CNIC comes with more than 5 different first names (same flag, from the file only). Not for birth dates: many pupils share one.
- **S13 medium [R], older than this slice: JSON routes have no body cap, even without login.** Five 100 MB posts to `/auth/login` for a school that does not exist: API memory 125 -> 688 MB, `/health` up to 0.8 s; a 50 MB one is echoed back in full in the 422. Small and safe now: FastAPI 0.168 has `FastAPI(max_body_size=...)`; set 3 MB in `main.py` and `platform_main.py`. Tried with 3 MB: declared and chunked 4 MB bodies = 413, all import tests pass. The proxy should also cap size and body time at deploy (slow bodies without login); not a replacement.

**S6 judged**
- Lead's rule instead of refusing files: accepted. 2,000 birth dates for one name: nothing shown; spelling variants count together; the flag depends on the file only.
- Split over files: 5 values x 60 files = 300 guesses a day per target and user. Phones: useless. A birth date, full name and class known: a few days at the full limit, visible in `student_imports`. Accepted.
- CNIC alone ("belongs to a family you cannot add to"): accepted. It gives no name, and without it the office would create a second family. With S6b fixed it cannot be turned into a child's name in bulk.

**Closed**
- S1 [R]: 60 slow uploads, other school 0.16 s, each cut at 30 s. S3 [R]: long cell 422; 500 rows of worst-case 500-character cells 2.0 s. S7 [R]: unknown or huge row 422.
- S2 [R]: 12 rows / 12 guardians import, 13 refused; also by CNIC, by a number + CNIC chain, and on a later file; an existing guardian may still join a full family; 500 rows `N/A` = 500 families.
- S4 [R]: after 1,000 typed `STU-` and `FAM-` numbers and one huge one, the import and 6 parallel form admissions got the next free numbers. S5: backend test [R].
- Upload counter [R]: 40 parallel uploads = 20 accepted, 20 x 429, one open. Rejected files are not counted, but they also reveal nothing.
- `core/body.py` [R]: missing, unsigned (`alg none`), altered and expired tokens = 401 before the body; foreign school's token and old token version = 401 after it (later checks still run); chunked works, chunked or declared 3 MB = 413; bad, negative, short or double length = 400.

**Web part [C]: pass.** Upload: same-origin check, exact `text/csv` (another site needs a preflight), 2 MB while reading, UUIDs checked, token only from httpOnly cookies. Template and errors routes: GET only, `no-store`, `nosniff`, fixed redirect path. Pages and actions: login + `students.manage`, module and branch by the API; not on the platform host. No unsafe HTML, nothing kept in browser storage. Low: `readFile` has no time limit of its own (holds up to 2 MB before login is checked).

**Runs:** import suite through PgBouncer with the 3 MB cap: 28 passed, 0 failed; own probes: 5 test groups, 16 raw requests, 5 load runs. **Re-check after the fix:** S12, S6b, S13 only.

## Backend (fix S12, S6b, S13)
**Verdict:** fixed, ready for security re-check. Import, body limit, auth, platform, openapi, guards and isolation tests: 119 passed, 0 failed (private DB in testdb2, no PgBouncer); ruff, format, mypy clean. Full suite: lead. 2,000-row import 8.3-13.8 s on the shared PC (write path unchanged).
- S12: `core/gate.py`, taken in the body-first route before any database work, for upload, GET, decisions, errors.csv, run and discard (not list, template). One at a time per user, 4 at once **per process** (N API processes = N times). A user may have 8 under way (arriving, waiting, running); more = 429. Others wait up to 30 s with no connection, then 503. Released on errors, cancel, timeout, disconnect. Checks use a thread that is always free (no wait for a thread while connected).
- Other school under 30 parallel GET/PUT on a 2,000-row file: waited at most 0.4 s (one user, pool 2) and 0.9 s (six users, pool 5, all 30 = 200).
- S6b: hidden matches also left out when one phone or CNIC has over 5 first names in the file (flag set); not birth dates.
- S13: `FastAPI(max_body_size=3 MB)` in `main.py` and `platform_main.py` (checked in FastAPI 0.168 / Starlette source). Import keeps its 2 MB JSON message; above 3 MB the 413 body is the framework's plain "Content Too Large".
- Limit left: a user's 9th request is refused before its body is read; 4 busy users can make another school's import (only imports) wait. The proxy still needs size and body-time limits.
**For frontend** (client files unchanged):
- 429 "too many import requests at once: wait for the others to finish" and 503 "the import is busy: try again in a moment", both `Retry-After: 5`, on the gated routes. 429 on upload is also the upload limit: tell them apart by the text. 503 is safe to retry; run is idempotent.
- A request may now wait up to 30 s: the web's call timeout for import routes should be longer than that.

## Security (third check, 5cb9d9f)
**Verdict: PASS** (no critical/high left). S12, S6b and S13 closed; S14-S15 are new follow-ups for fss-backend. Private DB in fss-qa-testdb2 behind a throwaway PgBouncer (pool 20), real uvicorn, busy PC: another school's student list took 0.2-0.4 s (first run 0.7-1.5 s) with nothing else running. All `[R]` unless marked `[C]`.
- **S12 closed.** 30 parallel GET or PUT by one user = 8 answered, 22 x 429; the other school waited 4.4 s / 2.3 s in the loaded first run (was 15 / 27 s). Calmer run: 0.7 s typical with one user, 2.1-2.7 s with six (`/health` 0.15 s): what is left is CPU, not connections.
- **Gate:** 40 clients that hung up while queued or running, a token that expired in the queue (401 after its turn), 503s and bad files: all turns came back. The key comes from the verified token (school + user), so nobody takes a turn unsigned or for another user; school A's token on school B = 401. An unlinked or disabled user's valid token gets a turn, but only until the first DB check [C].
- **Memory:** 80 uploads of 1.9 MB by ten users: API 92 -> 152 MB. One user holds at most 8 x 2 MB.
- **S6b closed:** a phone or CNIC with 2,000 names finds nothing, also with the phone written 7 ways and the CNIC with or without dashes. Up to 5 names per value are still answered (300 a day per phone and user at the full limit): accepted. **S13 closed** on both APIs, declared and chunked.
- **S15 medium: one import plus ordinary admissions still stops other schools** (`common.free_numbers`). `run` holds the school's number counters for the whole import, and admissions wait for them with a DB connection each. 30 parallel admissions during a 2,000-row import: another school waited **15.5 s** (30 admissions alone: 0.8 s). It ends with the import and needs about 20 at once, so not high. Fix before the pilot: `SET LOCAL lock_timeout` of 2-3 s in the form paths (not in `run`), answered as 503 "an import is running, try again in a moment".
- **S14 low: `Gate(running=4)` gains nothing.** The checks share one Python lock: with 2 the 24 requests took as long (19-25 s against 18-22 s) and the other school's list halved (1.1-1.3 s). Set 2.
- **Busy users delaying another school's import: low, accepted.** First come, first served, one turn per user; 30 users at once delayed a foreign import request by 26 s, over 30 s = 503, safe to retry. At deploy: API processes x turns must stay well under the DB pool.
**Runs:** import + body limit tests through PgBouncer: 32 passed, 0 failed (2 load tests left out, replaced by mine). Fee reports still queue for threads while connected (`off_loop`) [C]: not measured, worth its own check.

## Backend (S14, S15)
- S15: the student, staff and family forms wait 2.5 s for a number counter, then 503 "an import is running, try again in a moment" (`Retry-After: 5`); nothing is saved. `tenancy.set_lock_wait` sets it for this transaction only and puts it back. 30 admissions during a 2,000-row import: another school waited 3.1-3.8 s (was 15.5 s; test through a pool of 20, no PgBouncer). S14: `Gate(running=2)`.
- Challan and receipt numbers are other counter rows (`challan`, `receipt`): an import does not block them.
- Still waits, holding a connection: the import's `FOR UPDATE` on the branch's sections. It blocks enrolments there (form with typed admission no and existing family, or moving a student) and other inserts pointing at those sections (attendance marking). Not changed.
- Import, students, staff, guards and isolation tests: 92 passed, 0 failed (private DB in testdb2); ruff, format, mypy clean.

## QA
**Verdict: SEND BACK (fss-frontend)** (2026-12-25, code c0a4da7). The import itself passes; other screens misreport while an import runs.
Own stack with a fresh DB (APIs 8012/8013, web 3210); dev only read (both schools: imports list, template, students 200; at 0018).

**Bugs** (repro: `QA_PSQL=fss-qa9-db` + spec 30; a 2,000-row import running, 10-12 s on a fresh school)
- **Q1 high (frontend, `lib/auth/api.ts` TIMEOUT_MS = 5000):** saving a class's attendance shows "Could not reach the server... Try Save again" after 5.2 s, but it IS saved once the import ends. A second press says saved.
- **Q2 high (same cause):** brother/sister with a typed admission number into a class: "We could not reach the school's server", but the student IS created. Second press: "This admission number is already used." Fix both: longer timeout for writes (longer than an import), or the API refuses these after a short lock wait (fss-backend).
- **Q3 medium (frontend):** admission during an import: the API says 503 "an import is running, try again in a moment", the screen says "We could not reach the school's server". Typed values are kept, nothing is saved, the next press works.
- **Q4 low (frontend):** check screen with Urdu guardian names: phone 0345-1717570 shows as "1717570-0345" (desktop) or split (360px). Stored correctly; needs `<bdi>`.
- Low, owner to decide: a semicolon file only says columns are missing; plain "CSV" from Excel turns Urdu into "????" and the line is "Ready"; a phone that lost its leading zero is accepted; student search names appear in API access logs (older than this slice).

**Passed**
- Specs 27 (5) and 29 (6, incl. real 429 and 503 on screen): all pass on c0a4da7. Spec 29 on c14a62a: first run 5 passed, 1 failed (my own "1899" vs "1,899").
- Spec 30 on c0a4da7, last full run: 2 passed (sibling, staff form), 3 failed (Q1, Q2, Q3).
- API scripts (run on c14a62a; only queue size and lock waits changed since): every imported row equals the file on screens and DB; audit names the user; attendance and challan for an imported student; CNIC / family-number siblings, phone-only question, same file twice, half-existing file, hidden branch match, 40 same names; double press, two users, rights and module removed, section/session closed; 20-uploads limit; rows cleared on import, discard, expiry; no row values in logs. 2,000 rows: check 1.0 s, import 9.6 s, all rows equal the DB.
- MCP 360px and desktop: check and confirm screens.
- vitest 183 passed, mock e2e 89 passed (same web code); eslint, tsc clean with specs 29, 30.
- Full API e2e on a fresh separate stack (c0a4da7, without `QA_PSQL`): 211 passed, 5 failed, 9 skipped, 8 did not run. The 5 failed files (06, 23 paper, 24, 25, auth) rerun: 26 passed, after giving my stack `LOGO_BASE_URL`, one fee check run and `API_CONTAINER` (those 3 failures were my stack).
- Spec 25 "closed class" test was flaky (my spec): Enter sent while the page was still streaming in, so focus stayed on the body. Added one visibility wait; then 6 of 6 repeats (run cut by my time limit) and the whole file 3 passed; tsc, eslint clean.
- Spec 06 `:107` stuck on "Signing in..." once in the full run (some 429s in the API log), passed on rerun: cause **not proven**.
- The 9 skipped: 29 (503) and 30 (5) ran separately (above); account lockout, platform API down and shell API down were **not run**.
- Import gets slower as the school grows (spec 30: 12 s to 26 s after repeated 2,000-row imports, ~20k students).

**Not tested:** a real Excel program (files were built the way it saves them), real phone, installed PWA, PgBouncer (Security did), more than one API process.

**How to try:** `city-grammar` mein `admin` se login (password `apps/api/scripts/seed_dev.py`). Students -> "Import from a file" -> "Download template", file bhar kar "CSV UTF-8" save karein, "Upload and check", errors dekhein, phir "Import students".

## Frontend (fix Q1-Q4)
**Verdict:** ready for QA's live run of spec 30. vitest 186/186 (31 files), eslint 0, tsc 0. Nothing was run in a browser (spec 30 only listed: 5 tests).
- **One helper** `lib/school/write.ts` + `scall` flags the API's 503 "an import is running": every write in students, school, roll-call and staff-attendance actions says "A student import is running. Nothing was saved. Please try again in a moment." (Q3).
- **Writes wait 20 s** (`writeSignal`); reads stay 5 s (Q1, Q2). No answer now says it may or may not have been saved (students/school: check before trying again; attendance sheets: press Save again). A dropped browser connection on a sheet keeps its old text.
- **Typed/chosen values kept:** class teacher and class subjects now keep the choice after a refusal; the other forms already did.
- **Q4:** `Joined` (`<bdi>` per value) on import check rows and the students list; `Fact` wraps its value in `<bdi>` (detail cards).
- **Spec 30:** each case is "saved" or exactly the import message, with "nothing saved" checked in the data before the second press. New family and sibling must get the message.
- Fee actions are unchanged (not asked; their routes have no short lock wait).
- **For backend:** `core/locks.py` still has a `print("WAITED ON:", ...)`, which looks like a debug line.

## Backend (fix Q1, Q2)
**Verdict: done.** A user write that waits behind a running import now answers 503 after 2.5 s of lock waiting, with `Retry-After: 5`, detail exactly "an import is running, try again in a moment" (as the counter already did), and the whole request rolled back.
- `app/core/locks.py` (new): the one 55P03 -> 503 mapping, `SHORT_LOCK_WAIT` for routes, `set_lock_wait` underneath. `students/common.py` uses it for the admission counter. No migration, no schema change, import waits and lock modes unchanged.
- Covered: `saveAttendanceSheet`, `createStudent`, `updateStudent`, `enrollStudent`, `updateSection`, `deleteSection`, `deleteClass`, `setClassTeacher`, `updateAcademicSession` (rename).
- Where admission waits: auto number on the `number_sequences` insert; typed number into a section on the `enrollments` insert (FK check on the section, also with no capacity); a number the file also uses on the `students` insert (unique index). Attendance waits on the section `FOR NO KEY UPDATE`.
- Checked, do not block: student name edit, add guardian, guardian edit, student status, class level order, new section, branch rename/address (so `updateBranch` has no short wait), set-current session, new staff.
- One import wait per request: a form past the counters cannot then meet the section locks (the import takes counters first and holds both).
- Note: on these routes any lock held over 2.5 s gives the same message, also when the holder is not an import.
- Not covered: the import's own decide/discard/run routes (their waits are unchanged by instruction). Fee writes were checked by code reading only (key-share references, separate counters), not by test.
- Test: `test_writes_behind_a_running_import_answer_503_and_save_nothing` (a real import held open before commit; 12 writes 503 in under 4 s, nothing stored, each saves or gives its own 409 after release).
- Run: affected files + guards 132 passed, 0 failed (student import, students, attendance, staff attendance, guards, tenancy, roles, isolation, openapi); ruff, format, mypy clean. Full suite not run.

## Security (Q1-Q4 fix)
**Verdict: PASS** (no critical/high; one medium follow-up, S16). Read only, nothing run: uncommitted diff, `core/locks.py`, the import's locks, the foreign keys, every write route in students, attendance, fees, `api_v1.py` and `iam.py`.
- **S16 medium, fss-backend + fss-frontend: one route is missed, `generateChallans`** (`fees/challans.py:360`; insert at `:270`). `fee_challans.section_id` references `sections` (`0010_fees_core.py:125`); that check takes a key-share lock, which does wait for the import's `FOR UPDATE` on the branch's sections. The handoff note "key-share references" is therefore wrong for this route.
  - Effect: billing an existing class during an import waits for its commit, holding a DB connection, the challan counter and that class's challan rows, so payments for those pupils and other billing runs wait too. The web gives up after 5 s (`fee-desk/actions.ts:123`), but the challans are saved later. Money stays right: one challan per pupil and month, a second press skips them.
  - Fix: `SHORT_LOCK_WAIT` on this route; in the web `writeSignal` and the "may or may not have been saved" text for it. Add it to the blocked list of the backend test. Before the pilot.
- **Transaction-local: yes.** `set_config(..., true)` ends with the transaction, so nothing stays on a PgBouncer or pooled connection. `free_number` puts the previous value back.
- **Same session: yes.** `_short_lock_wait` and the route use the same cached `CurrentTenantDB`, both with function scope.
- **503 rolls back whole: yes.** The mapping sits inside the tenant transaction, so its error passes through `session.begin()`. The covered routes have no commit, second session, job or message of their own. No deferred constraint on their tables, so no lock wait at commit escapes the mapping.
- **Order: no change.** Login and module check run first, then the setting (no lock), then the permission guard. The routes check branch and existence before they lock, so 401/403/404 stay as they were. The 503 only says an import (or another long write) is running in the user's own school.
- **20 s web writes: fine.** The API does not stop when the web gives up, so a longer wait holds no extra DB connection. Covered routes answer after 2.5 s per lock.
- **Double submit: no new risk.** Buttons stay disabled while saving; both attendance sheets are safe to save again (unchanged rows are skipped, no false conflict). A new student or staff member with an automatic number can still be created twice after a real timeout; the text now says to check first, which is better than before.
- **Nothing else missed.** The other uncovered writes touch no row or key the import locks. `core/locks.py` has no `print` any more. `<bdi>` output is escaped by React.

## Lead (S16 fix, 2026-12-25)
- `generateChallans` now takes `SHORT_LOCK_WAIT`; the web waits 20 s and says "A student import is running..." (all fee writes map that 503 through `writeMessage`). Added to the blocked list of the backend test (13 writes).
- Full API suite before S16: 287 passed, 2 skipped, 0 failed. After S16: import (busy test), fees api/discounts/integrity, guards, openapi pass; vitest 186, eslint, tsc, ruff, mypy clean.
