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
