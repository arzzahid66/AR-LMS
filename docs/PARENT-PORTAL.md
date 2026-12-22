# FSS LMS: Parent Portal (PWA) Design

Status: draft v1 (2026-12-22).
We had no parent login for the reference portal, so these screens are **derived from the admin side**: the admin features below create data or actions meant for parents. Verify against a real parent account later if one becomes available.

Parents are the main users of the installable PWA, so this portal is mobile-first.

---

## 1. Evidence from the admin side → what the parent needs

| Admin-side feature seen | Implies on parent side |
|---|---|
| "A parent portal account will be created automatically with login credentials" at student registration | Parent login, first-login password change |
| Families / sibling grouping, family-wise challans | One parent account → **all their children**, child switcher |
| Fee challans, family vouchers, online payment gateways, bank transfer requests | View/download challan, pay online, upload bank-transfer proof |
| Communications: teacher–parent direct chat, fee reminders, school-wide alerts | Inbox / chat with teachers, alerts |
| Delivery prefs: push, attendance alerts, fee alerts, announcements | Notification settings |
| Student attendance (status P/A/L/Leave), leave applications | Attendance calendar, apply for leave |
| Daily diary with attachments | Homework / diary feed |
| Exam date sheet, roll-number slips, result cards | Date sheet, slip download, result card |
| LMS: live classes, video lectures, PDFs, assessments, results | Learning section (mostly the student's, parent can view) |
| Timetable (class-wise) | Child's timetable |
| Academic calendar, announcements | Events and notices |
| School shop "add to fee challan" | Shop purchases on statement |
| Birthdays | (optional) birthday greeting |

### Confirmed by the user (from a parent app they were shown, 2026-12-22)
- **Namaz / Salah tracker**: parent marks daily whether the child prayed (5 prayers) → teacher/admin can see trends
- **Diary**: view daily diary / homework
- **Applications**: submit leave applications (seen on admin side: "Full Leave… For <child>… Fever", approved/rejected by school)
- **Fee payment**: pay online, or pay at the bank and **upload a screenshot + reference** → the school's **accountant verifies** in "Transfer verification" (pending/approved/rejected; fee balance changes only on approval; each request shows which challans it pays)
- **Syllabus**
- **Reports**: test reports, term/annual result cards, academic performance (grades, average %, position)

Separate logins: a parent whose children are in two different schools uses two separate portals/accounts (decided).

## 2. Screens

### 2.1 Auth & onboarding
- Login (school subdomain, username/phone + password; OTP later)
- First-login: forced password change, "Install app" prompt (PWA), enable push notifications
- Forgot password → reset link / OTP (no admin-visible passwords)

### 2.2 Home (per selected child)
- **Child switcher** at the top (photo, name, class-section)
- Today card: attendance status today, arrival time if card/biometric
- Fee card: current dues, due date, "Pay now"
- Latest diary / homework, next exam, upcoming events
- Unread messages / announcements badge

### 2.3 Fees
- Challan list (month, amount, status: paid/partial/unpaid/overdue)
- Challan detail: line items per head, per child (family voucher), discount, late fee
- **Download/print challan PDF** (bank-payable)
- **Pay online**: JazzCash / Easypaisa / card (whatever the school enabled)
- **Bank transfer**: show school bank details → upload proof → status "pending verification → confirmed"
- Payment history + receipt download

### 2.4 Attendance
- Monthly calendar (P/A/L/Leave colors), % this month and session
- **Apply for leave** (dates, reason, attachment) → status tracking
- Push alert on absence / late arrival

### 2.4a Namaz tracker (Islamic schools; school can switch it off)
- Daily checklist: Fajr, Zuhr, Asr, Maghrib, Isha (prayed / missed / prayed late), filled by the parent
- Weekly/monthly streak and % view for parent; class-wise summary for teacher/admin
- DB: `prayer_logs (tenant_id, student_id, date, prayer, status, logged_by)`, unique per student/date/prayer

### 2.5 Academics
- Daily diary / homework feed (with attachments)
- Test reports (each class test), term and annual report cards, progress over time
- Timetable (week view)
- Exam date sheet, roll-number slip download
- **Result cards**: per exam, subject marks, grade, position/remarks, PDF download
- Syllabus

### 2.6 Learning (LMS)
- Live classes (join link at session time)
- Video lectures, PDF resources
- Assessments: due/submitted/graded with score (child does them on the student login; parent sees status)

### 2.7 Communication
- Inbox: school alerts + **direct chat with class/subject teachers** (only if school enables it)
- Announcements list
- School calendar / events

### 2.8 Profile & settings
- Parent profile (phone, email, address): edit requests go to admin approval
- Children's profiles (read-only)
- Notification preferences: push / WhatsApp, attendance, fees, announcements
- Change password, logout, language (English / Urdu, RTL support)

## 3. Permissions and data access
- Parent role sees **only children linked via `student_guardians`**. Enforce in the API (and optionally a second RLS policy keyed on `app.user_id`).
- School admin controls (Settings → Parent Portal): which modules parents see (e.g. hide results until published, disable chat).
- Results visible only after the admin publishes them.

## 4. Phase mapping
| Phase | Parent portal scope |
|---|---|
| 1 | Login, child switcher, home, fees (view + challan PDF + history), attendance view, announcements |
| 2 | PWA install + push, online pay + bank screenshot (accountant verifies), leave apply, diary, namaz tracker, syllabus, timetable, date sheet, test/annual reports, chat |
| 3 | LMS view, shop statement, Urdu UI |

## 5. Related roles (separate screens, same PWA)
- **Student portal**: diary, timetable, LMS (do assessments), results, attendance
- **Teacher portal**: mark attendance (own sections), diary entries, marks entry, chat with parents, own attendance/salary slip, leave apply
