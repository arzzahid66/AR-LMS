# Handoff: M4 PDF challans (student, class, family)

- **Milestone:** M4 (deferred fee items; owner go-ahead 2026-12-24)
- **Branch:** feature/m4-fees-pdf (worktree), merged by the lead into feature/m4-fees
- **Feature flag:** module `fees`
- **Goal (one line):** the office prints or sends a proper challan as a PDF: one student, a whole class at once, or one family slip with all brothers and sisters.
- **Status:** backend ☑ · security ☐ · frontend ☐ · pwa-mobile ☑ · qa ☐ · owner ☐

## Scope (lead, 2026-12-24)
RULES R4, R5.4 (school branding on PDFs), R6 (WeasyPrint), R10.5 (current docs first). (A) = lead assumption, the owner can overrule it.

1. **Student challan PDF:** A4 landscape, three equal copies side by side: bank, school, parent (A). School name, logo, colours, branch; student, admission no, class, section; month, issue and due date; charge and discount lines; this month's total; previous balance and total payable now (live, as on the challan screen); amount paid so far; challan number. Void, paid and zero-total challans say so clearly.
2. **Class PDF:** all non-void challans of a class or section for a month in one file, in roll order, one page per student.
3. **Family slip (A):** one page that lists the open challans of all brothers and sisters in the caller's branches, with a subtotal per child and one family total. It is a printout, not a new ledger document: collection stays per student, and `family_id` on challans stays unused. Payment for a whole family in one go is out of scope.
- Permission `fees.view`, branch-scoped, same 404 rules as the challan endpoints. No guardian phone or CNIC on the PDF.
- Amounts come from the same functions the API uses; nothing is recomputed in the template.
- Urdu names must render correctly (right-to-left, joined letters), mixed with English on one line. Bundle an open-licence font; do not download anything at run time.
- **Rendering is a security boundary:** all data escaped, no URL fetching at all except our own bundled files and the school's logo through a strict path (no `file://`, no internal addresses, no redirects). A missing or slow logo never blocks the PDF.
- Rendering must not block the event loop; limit the work per request (a class of 60 in a few seconds; refuse sensible maximums) and simultaneous renders per process. `Cache-Control: no-store`, safe file names.
- Dockerfile and CI get the system libraries; keep the image small. The app must still start where the libraries are missing (Windows host): import on use, and answer 503 with a clear message.

**Frontend (later step):** "Download PDF" on the challan, "Print class challans" on the challan list and after generating, "Family slip" on the student fee page; loading and error states; works on a phone.

**Out of scope:** sending by WhatsApp or email, stored PDFs, barcode or QR payment, bank integrations, custom templates per school, receipt PDF (the browser print stays).

## Backend

**Verdict: DONE, one target missed: a class of 60 takes about 13-30 s on the dev machine (18 s through the API), not "a few seconds".**

Endpoints (`fees.view`, module `fees`, `application/pdf` attachment, `no-store`, ASCII file names; no new table or migration):
- `GET /api/v1/fees/challans/{challan_id}/pdf`: A4 landscape, bank / school / parent copy
- `GET /api/v1/fees/challans/pdf?class_id=&period=&section_id=`: non-void challans, roll order, one page each; 404 if none
- `GET /api/v1/fees/students/{student_id}/family-slip/pdf`: A4 portrait, open challans of siblings in the caller's branches

Code: `modules/fees/pdf.py`, `pdf_render.py`, `templates/`, `fonts/` (Noto Sans + Noto Naskh Arabic, OFL 1.1, licences beside them). `_detail` renamed `challan_detail`. Dockerfile: 4 Pango packages + `uv sync --no-cache`. CI: same packages + `FSS_REQUIRE_PDF=1`.
Versions (PyPI, 2026-12-24): WeasyPrint 70.0, Jinja2 3.1.6; install, URL fetcher and security pages read at doc.courtbouillon.org.

Limits: 100 challans per class file (422), 20 children per family (422), one render thread per process, 4 running or queued (503 + Retry-After), no libraries = 503. Logo: 512 KB, 2 s.
Timings (Windows Docker, varies with load): 1 challan 0.3-1.5 s (first 3-5 s); 60 pages 13-32 s; 100 pages 31-52 s; peak RSS 435 MB at 100 pages.
Image: 459 MB to 476 MB (compressed 108 to 115); `--no-cache` removed the uv cache that was in the old image.

Decisions: transaction committed before logo fetch and render; "previous balance" and "total payable" are the live figures (no per-month snapshot lines); void shows no payable; Naskh, not Nastaliq.
**Lead to decide:** logos need the new env `LOGO_BASE_URL` (web origin, e.g. `http://web:3000`); unset (compose and `.env.example` not changed) = no logo. A big class print delays other PDFs in that process, for every school.

Tests: host 195 passed, 2 skipped (Pango); container with real rendering: 197 passed, 0 skipped. ruff + format clean; mypy: 4 errors, all in `tests/test_fees_reports.py` (not touched here). Samples: `screens/m4-fees-pdf/`.
Run: `docker build apps/api`; `tests/test_fees_pdf.py`. TS client not regenerated (openapi.json is).

**fss-security:** `pdf_render.py` (fetcher serves memory assets only; autoescape; control/bidi characters stripped; logo SSRF rules; SVG with DTD refused; PNG size cap, JPEG relies on Pillow's bomb check); no per-user rate limit, so one `fees.view` user can keep the render queue full; no audit row for downloads; template CSS takes only regex-checked hex colours.
**fss-frontend:** three buttons; fetch with the bearer token and save the blob; show a spinner (up to a minute for a class), handle 404 (nothing to print), 422 (print by section), 503 (retry); disable while loading; `make gen-client` first.

## Frontend
**Verdict: DONE.** `PORT=3210 pnpm --filter web e2e:api` with 15, 18, 21, 22: 37 passed. eslint, tsc clean; vitest 145 passed.
- Buttons (`fees.view`, API mode, module `fees`): "Download PDF" on every challan (also void, paid, zero); "Print class challans" on `/admin/fees` (class, section, month; prefilled from the filters) and after generating; "Family slip (PDF)" on the student fee page.
- Family slip is replaced by a reason when this student owes nothing and has no brother or sister (needs `students.view`; without it the button always shows).
- Route `/admin/fees/pdf/{challan|class|family}`: ids and month checked, fixed API targets, server token, `no-store`, plain file names, bare status on failure, cross-site requests refused (403), 120 s limit.
- Button: fetch then save in the same page (no new tab), spinner, one request at a time, "Save the PDF" link stays. Messages for 404, 422, 429/503, time-out, lost line, signed out.
- Files: `lib/fee-desk/pdf.ts` (+test, includes the route), `components/fee-desk/pdf-button.tsx`, `class-print.tsx`, `app/(admin)/admin/fees/pdf/[kind]/route.ts`.
- Spec `22-fee-pdf-api.spec.ts` reads the real PDFs with `pdftotext` (Git for Windows has it; CI would need poppler-utils).
- Open locally: `make dev`, `/login?school=al-noor` as `admin` (seed password), Fees; module `fees` on.
- Failed runs while building (all spec mistakes): family check after next month was billed; seed teacher must change password; "Al Noor" spelled "Al-Noor".
- Not tested: real phone, installed PWA, iOS Safari saving; 429 and real 503 from the renderer (only simulated); a class near 100.
- **pwa-mobile:** save/open on Android and iOS, both in the browser and installed; long wait with the screen locking.
- Shared data (city-grammar): each run of 22 adds a "Pdf <run>" class (4 students, 2 months, a waiver, a payment, a void) and a teacher `e2e-qa22-<run>`. Fees left off; al-noor read only.

## PWA / Mobile
**Verdict: PASS** (after the fixes below). 360x640, 390, 768, 1280, left-to-right and right-to-left, plus a Playwright MCP pass at 360. Also covers "Frontend (fix B1-B3, R1)" of the discounts handoff.
- **Checked:** Download PDF, Family slip, class print (list and generate): slow line, second tap, 503/504, lost line, ready + "Save the PDF", no new tab; no-answer messages on void, reverse, setup, generate; receipt with discount and earlier payment (screen, one A4 page).
- **Fixed:** what the PDF button said was below the fold, so a tap seemed to do nothing, and focus was lost (`pdf-button.tsx`). The no-answer message on void/reverse/setup was cut off at the bottom edge: `FormAlert` (`auth/form-bits.tsx`, shared by every form) now scrolls itself into view.
- **PDF page at A4:** readable, three copies clear, Urdu joined and right-to-left. Minor, fss-backend: the Urdu name is smaller and lighter than English ones (no bold, small Naskh). No logo here (`LOGO_BASE_URL` unset, as noted above).
- **Not tested:** real phone, installed PWA, iOS saving, screen lock during a long class file, a real 503/429, the 150 s client time-out.
- **Run:** `PORT=3210 pnpm --filter web e2e:api` 15, 16, 18, 19, 20, 21, 22: 57 passed, 1 failed, 1 not run; 16 alone again 6/6. The failure was 16's slow-line save taking over 5 s (button still "Saving…"). eslint, tsc clean; vitest 145 passed. Auth, school and student specs not run after the `FormAlert` change (QA).
- **Failed runs while working:** spec 20, four times: the two fold defects, a crash from my first `FormAlert` effect (fixed), a wrong receipt in the new test.
- **Screens:** `docs/handoffs/screens/m4-fees-pdf/`. Spec 20 now has 10 tests (PDF, no connection, receipt).
- **Dev data (city-grammar):** "Mobile Screens" gained a Rs 100 payment; specs added their usual rows. Fees off; al-noor only read.
