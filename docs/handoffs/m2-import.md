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
