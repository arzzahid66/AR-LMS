# Handoff: M4 PDF challans (student, class, family)

- **Milestone:** M4 (deferred fee items; owner go-ahead 2026-12-24)
- **Branch:** feature/m4-fees-pdf (worktree), merged by the lead into feature/m4-fees
- **Feature flag:** module `fees`
- **Goal (one line):** the office prints or sends a proper challan as a PDF: one student, a whole class at once, or one family slip with all brothers and sisters.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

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
