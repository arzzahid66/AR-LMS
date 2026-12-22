# Reference Portal: Feature Analysis

Source: a competitor school-management demo portal, reviewed read-only on 2026-12-22 (admin role).
Purpose: a feature checklist for our multi-tenant school LMS (first-phase target: ~100 schools).
We use it to scope **features and workflows only**. Our UI, branding, copy and code are our own.

---

## 1. Platform-level observations

| Area | What they do | Note for us |
|---|---|---|
| Tenancy | One school per workspace, with **branches** ("Main Campus branch workspace") | Model it as Tenant (school) → Branch (campus) from day one |
| Roles | Admin, Teacher, Accountant, Parent, Student (job titles like Principal and Vice Principal are staff designations) | Add a Super-Admin (our side) + a configurable role/permission matrix |
| Portals | Admin web, plus Parent and Student accounts created automatically at registration | Parent, Student and Teacher portals + a mobile-friendly PWA |
| Locale | PKR currency, Form-B/CNIC fields, Urdu + English content | Per-tenant currency, ID-field labels and bilingual content |
| Notifications | Web push, in-app chat, WhatsApp settings | Channels: push, WhatsApp, SMS, email |
| Self-service public site | Each school gets a landing page (hero, sections, admissions, contact) | Tenant website builder + online admission form |
| ⚠️ Anti-pattern | Access Management shows a "**Saved Passwords**" list (passwords kept retrievable) | **Do not copy.** Store hashed passwords only; use reset links or OTP |

---

## 2. Module map (full sidebar)

### Dashboard
- KPI tiles: total students, teachers, classes, collections, today's attendance %
- Quick actions: Register Student, Attendance, Fee Challan, Quick Fee Collection, Fee List, Announcements, Salary Slips, Fee Heads
- Academic calendar with event types (Holiday, Exam, Meeting, Event, Sports, Other) + upcoming events
- Monthly fee collection: collected vs. billed, Paid / Partial / Pending / Overdue counts and amounts
- Today's collections (receipts today)
- Monthly financial overview: income (fees / other), expenses (salaries / other), net profit
- Staff attendance today: Present / Half-day / Late / Leave / Absent
- Student attendance, class-wise today: bar chart with Good (80%+) / Fair (60–79%) / Low (<60%) bands

### Reception
- Admission Enquiries
- Visitor Register

### Communications
- Real-time chat inbox: direct messages between admin, teachers, parents and students
- School-wide alert broadcast, fee-reminder broadcast
- Toggle: allow direct teacher–parent chat
- Per-user preferences: push, attendance alerts, fee alerts, announcements
- "Ask Robo" virtual assistant (AI helpdesk)

### Students
- All / Inactive students, Alumni; filters by class, section, status; Print / Import / Export
- **Register Student** (4-step form):
  1. Identity: photo (+ **face-recognition enrolment**), name, DOB, gender, Form-B no., father's CNIC, email, nationality, religion, blood group
  2. Class & enrolment: class, roll no., enrolment date, address
  3. Parent/guardian: create new or **link an existing parent** (sibling support); parent portal account auto-created
  4. Emergency contact & medical notes
- Import Students (bulk)
- **Duplicate Review Queue** (de-dupe on import)
- Promote Students (year-end class promotion)

### Families
- All Families (siblings grouped under one family)
- Guardian Duplicate Repair (merge duplicate parents)

### Staff
- All / Inactive staff, Add, Import
- Staff Salaries (monthly salary config) → Salary Slips
- Job Applications (careers intake)

### ID Cards
- Student and teacher ID card generation (print)

### Classes / Subjects / Assign Teachers
- Classes with sections, subjects, subject-teacher mapping

### Attendance
- **Student attendance** in 4 modes: Manual list, **Card/QR scan**, **Face recognition**, **Biometric** (+ hardware config, history)
  - Statuses: Present, Absent, Late, On Leave
- **Staff attendance**: Manual, Card scan, Biometric, Monthly view
  - Check-in/out, hours worked, half-day, **shift-based late fines**, "sandwich days" (leave between holidays), lecture count, salary type
- Leave Applications (approve or reject)

### Fees
- **Fee Heads**: Primary (recurring: tuition, generator, etc.) vs. Additional (admission, paper fund); frequency Monthly / Quarterly / Annually / One-time; active toggle. Amounts are set per class at generation time.
- **Generate Challan** modes: Class-wise, Student-wise, Semester/Bulk, **Family-wise (combined voucher)**; month, due date, academic year; per-student preview and edit before generating; save as draft
- **Quick Fee Collection** (counter): month challan counts (generated / paid / unpaid), class-wise status, receipt history; search by family, phone, challan no. or student ID
- Fee List (all challans, statuses)
- **Online payment gateways**: Bank transfer/IBFT (bank details), JazzCash, Easypaisa, cards (coming soon); credentials encrypted per school
- Bank Transfer Requests (parent uploads proof → admin verifies)

### School Shop
- **Counter / POS**: find student → basket → settle by cash, online, or **add to the fee challan**; channel cash/card/bank/online
- Inventory (stock per item), Challan Sync, Shop Reports

### Academics
- Syllabus
- **Daily Diary**: homework per class/subject with attachments
- **Smart Question Bank**: MCQ, short, long, true/false, fill-in-the-blank; grade → subject → chapter → topic tagging; difficulty and marks; **bilingual (English + Urdu)**; Draft → Pending → Approved workflow; bulk approve; "Pre Classes Studio"; question-bank setup in Settings
- **Paper Maker** (4-step wizard: Configure → Build → Arrange → Print): class, subject, header, exam name/type (Monthly, Mid-Term, Final, 1st/2nd/3rd Term), duration, marks, instructions; saved papers
- Exam Date Sheet, Roll Number Slips
- **Result Cards**: marks entry per exam/class/student, configurable card layout, grading bands (6), generated-results archive with print

### LMS
- Live Classes (scheduled sessions with a "Join class" link)
- Video Lectures, PDF Resources
- **Assessments**: timed quiz or homework/assignment, per class and subject, total marks, due date; Draft → Published → Graded & Finalized; review written answers
- Results

### Finance
- Expenses, Income Sources (feeds the dashboard P&L)

### Other
- Certificates (leaving, character, etc.)
- Reports: Student Attendance, Staff Attendance, Fee, Income, Academic, **Profit & Loss**
- Birthdays (students and staff)
- Timetable: class-wise and teacher-wise
- Announcements
- Training Videos (help content for school staff)
- Online Applications (public admission applications)
- Site Settings: school website CMS (General, Hero & Slides, Sections, Campus Life, Contact, Admissions, Appearance)
- Access Management: users, roles, password-change requests
- Settings: School Settings, Academic Sessions, Question Bank Setup, WhatsApp Settings
- My Profile

---

## 3. Phasing
See [PLAN.md](../PLAN.md) (Phases 0–3).

## 4. Where we can do better than the reference
- Super-admin console: tenant provisioning, plans/billing, usage metrics across all 100 schools
- Secure credentials (no retrievable passwords), audit log, 2FA for admins
- Real permission matrix instead of fixed roles
- Offline-capable attendance on mobile
- Per-tenant data isolation tested from day one (tenant_id + row-level security, or schema-per-tenant)
