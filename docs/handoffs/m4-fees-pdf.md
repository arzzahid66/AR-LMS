# Handoff: M4 PDF challans (student, class, family)

- **Milestone:** M4 (deferred fee items; owner go-ahead 2026-12-24)
- **Branch:** feature/m4-fees-pdf (worktree), merged by the lead into feature/m4-fees
- **Feature flag:** module `fees`
- **Goal (one line):** the office prints or sends a proper challan as a PDF: one student, a whole class at once, or one family slip with all brothers and sisters.
- **Status:** backend ☑ · security ☑ · frontend ☑ · pwa-mobile ☑ · qa ☐ · owner ☐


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

## Security

**Verdict: PASS for commit 9ee7b82** (no critical/high). S1 and S2 should be fixed in the renderer change now in progress, which was not reviewed and needs a re-check.

- **S1 medium, fss-backend. One user blocks PDFs for every school** (`pdf_render.py:206`). Queue of 4 per process, shared, no limit per school. Confirmed: 4 class prints by school A, school B's single challan gets 503; repeating them keeps it so. Other endpoints stay fine (0.08 s). Fix: per-school cap (e.g. 2, one per user), so a slot always stays free for others.
- **S2 medium, fss-backend. A small SVG logo hangs the only render thread** (`pdf_render.py:137`, `:51`). Nested `<use>` (4 levels x 10, 1.2 KB, no DTD) passes `image_type` and was still rendering when killed at 40 s; deeper nesting grows tenfold per level. There is no render timeout, so PDFs stop for all schools until a restart. Needs a super admin to set the path and the file to be on the web origin, hence not high. Fix: PNG/JPEG only (or refuse `<use>`), plus a hard time limit in a process that can be killed.
- **S3 low, fss-backend. Database work before the busy check** (`pdf.py:187`). A refused class of 40 still took 4.7 s of queries (`challan_detail` per student). Fix: check or reserve the slot first; load in bulk.
- **S4 low, fss-backend. Logo download can outlive its 2 s deadline** (`pdf_render.py:147`). The PDF goes on, but a host dripping header bytes kept the thread alive 12 s later (deadline is only checked in the body loop); threads come from asyncio's shared default pool, and downloads are not counted in the queue. Fix: small own pool, close the socket at the deadline, cache the logo briefly.
- **S5 low, lead to decide. Left brothers and sisters** (`pdf.py:255`). An `inactive` child in the caller's own branch who still owes is listed and counted in the family total. This fits Scope item 3 ("all"), but not the lead's review brief ("nothing of left students"). No access boundary is crossed: the caller can open that student. Pick one and add a test.
- **S6 low, fss-backend. Advisories, checked 2026-12-24 (pip-audit, OSV).** None apply to how we use the packages, by reading the advisories: Pillow 13.0.0 GHSA-rr9w-vmjp-9cg9 (ImageMath only; no fixed release yet); Debian 12 Pango CVE-2026-147322/147323 (crafted text attributes, no Debian fix listed), HarfBuzz CVE-2023-25193 (500 and 5,000 marks rendered in about 0.2 s), FreeType CVE-2026-95512 (needs a hostile font; ours are bundled). WeasyPrint 70.0, Jinja2 3.1.6 and the rest: none. Fix: update Pillow when released, rebuild the base image regularly.

**Attacked and held**
- Injection: hostile HTML/CSS/Jinja in school, branch, address, class, section, head, student name and admission no.: element tree identical to the harmless version for all three PDFs; no links, attachments or file content. Void reason goes through the same autoescape (read, not attacked). Colours: regex in code plus a database check.
- URLs: only the exact `asset:` names are served; `file://`, metadata address, `//host` and CSS imports inside an SVG gave nothing. `logo_key` is set by the super admin only (`fss_app` has SELECT); traversal, query and absolute URLs refused; redirects not followed. DNS: the host comes from our own env, never from data.
- Images: PNG 4096 px 251 MB peak; JPEGs of 13,000 and 20,000 px exceed the 512 KB cap; DTD refused.
- Isolation: other school, wrong host, other branch, missing permission, module off (suite); accountant in one branch + teacher in another gets nothing of the far or moved child, not in the total; far class 404.
- Numbers: five amounts on every challan equal the detail API, three copies each. No phone or CNIC in text or raw file; metadata holds only title and producer.
- Load: no `fss_app` database session open while rendering; event loop delay p99 37 ms, max 0.3 s; cancelled waiting jobs leave the queue, a running one finishes and is counted. A real socket disconnect was not tested.
- Image: runs as uid 10001, `/app` not writable. Licences permissive; Pyphen is GPL/LGPL/MPL (choose MPL/LGPL), fonts OFL 1.1 with texts.

**Run:** own image and database: `test_fees_pdf.py` 10 passed (class of 60: 21 s); 3 attack tests passed. Full suite not re-run.
**Re-check later:** `pdf_render.py`, `pdf.py`, `challan.html` after the speed change: escaping, fetcher, time limit, per-school cap, memory per worker.

## Backend (speed)

**Done: 60 challans in 9.7 s in the image (best of 3; runs 9.7-13.0 s, other containers lightly busy), 8.2 s with mounted source; 100 in 11-15 s; one challan 0.3 s (first 1.5-3.5 s). Was 13-32 s.**
- Cause: layout was most of the time. Each copy is now laid out once and painted three times (PDF form, WeasyPrint `Stream.add_group`, not public API: the render test guards upgrades). Signature lines sit at the sheet bottom; long challans continue on a second three-up sheet.
- S1: per school 1 class print and 3 single/family renders running or queued (lane limits 6 and 16), 503 + Retry-After; class and single lanes are separate. S3: place taken before any database work.
- S2: WeasyPrint runs in `pdf_worker.py` processes with no secrets in their env, killed after 20 s (single) / 90 s (class). Per API process: 2 single workers kept alive, 1 class worker ended after each job (largest 167 MB at 100 pages). Logos PNG/JPEG only, max 4 MP: **the SVG dev seed logos no longer print.**
- S4: logo download is asyncio with one 2 s deadline, socket closed. S5: a sibling who left but owes is listed, marked "left" (tested). S6: no change. Not done: no per-user limit, no bulk loading, no logo cache.
- `LOGO_BASE_URL` (web origin, e.g. `http://web:3000`): added to compose for `api`, empty default = no logo; owner adds it to `.env`.
- Image 521 MB (was 476; 459 before PDFs): `--compile-bytecode`, without which each new worker took 5 s to start. `openapi.json` regenerated (stale after the merge).
- Figures equal the challan screen (discounted, part-paid, earlier void + paid): tested. Tests in the image, full suite: 204 passed, 0 skipped. ruff, format, mypy clean.

## Security (re-check renderer + web)

**Verdict: PASS** for API commit 7847168 and web commit 2186ce1 (no critical, high or medium). S1-S5 fixed; S6 unchanged.
- **Workers held:** environment is only PATH and HOME, no inherited files; input is a JSON header plus byte counts, no pickle. Time limit kills in 3.0 s (set to 3), no zombie; works again after a kill or crash; both workers end after the API process is killed (a running one finished its job first, 21 s).
- **Limits held (real sockets):** school A sends 20 requests: 4 accepted, 16 get 503 (0.1 s); school B still gets its challan (5.8 s) and class print (15.8 s, it waits behind A's). Counters back to 0 after success, 404, 422, time-outs, a template error, cancelled jobs and a disconnect. Teacher gets 403 even when the lane is full. No `fss_app` session open while rendering.
- **Logos held:** SVG, GIF, EPS, 5 MP and text/ICC bombs refused; truncated or corrupt images still give a PDF; worker peak 105 MB. The 2 s total deadline covers connect and read, and closes the socket (read; suite test passes).
- **Escaping, isolation, amounts:** same attacks as before pass on the new templates; the private `add_group` paints only pages already laid out, so it adds no input path.
- **Web held:** three fixed targets, UUID and month checked, no free URL; file name and content type set by us, `no-store`, bare status on errors, no API text shown; the API decides access. Reviewed by reading; browser spec 22 not run by me.
- **R1 low, fss-frontend** (`app/(admin)/admin/fees/pdf/[kind]/route.ts:16`): only `cross-site` is refused, so a page on another school's subdomain (`same-site`, Lax cookies are sent) could start renders in a user's name; it cannot read the file. Fix: when the header is present, allow only `same-origin` and `none`.
- **R2 low, fss-backend** (`pdf_render.py:269`): a closed browser does not stop the render; the school's class place stays taken until it ends (6 s here, at most 90 s once running). Acceptable; optional: watch for the disconnect and kill the worker.
- **R3 low, fss-backend** (`pyproject.toml`): `weasyprint>=70.0` with a private method: pin `<71`. The worker runs as the same user as the API, so a native exploit could still read the API's environment; a separate user or container is a later hardening.
- **Run:** image of 7847168: `test_fees_pdf.py` 14 passed (class of 60: 9.5 s), 3 attack tests passed; web `pdf.test.ts` 7 passed. Event loop delay p99 14 ms; one 1.7 s peak, cause not found (test setup included).
