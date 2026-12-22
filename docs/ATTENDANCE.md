# FSS LMS: Attendance Design

Status: draft v1 (2026-12-22). Decision (user): **offer every attendance method; each school chooses which ones it uses.**

Reference portal had: students: Manual · Card · Face · Biometric · History · Hardware; staff: Manual · Card Scan · Biometric · Monthly.

---

## 1. Methods (all available, school switches each on/off)

| Method | Who marks | How | Needs | Phase |
|---|---|---|---|---|
| **Teacher in class** | Class/subject teacher on phone (PWA) | Opens own section → everyone defaults Present → taps absentees → Save. Works offline, syncs later | Nothing | 1 |
| **Manual (office)** | Admin/clerk | Same list for any class, bulk "mark all present" | Nothing | 1 |
| **QR / ID card scan** | Gate staff or teacher | Phone camera (PWA) or USB/2D scanner scans the QR/barcode on the student ID card → marks Present with time | ID cards with QR (ID Cards module), a phone or scanner | 2 |
| **Face recognition** | Gate tablet/phone | Camera matches face to enrolled photo (enrolled at registration via "Scan Face") | Face enrolment, tablet; privacy consent | 3 |
| **Biometric (fingerprint)** | Device at gate | ZKTeco-type device pushes punches to our API; we map device user ID → student/staff | Device + network | 3 |
| **Period-wise (optional)** | Subject teacher | Attendance per lecture, not just per day | — | 2 |

Settings → Attendance (per school, per branch):
- enabled methods (multi-select), default method
- day-wise or period-wise
- school timings: start time, late-after minutes, half-day rule
- who may edit after save, and until when (e.g. same day only; admin can override with reason)
- auto-notify parents on absent / late (push / WhatsApp)

## 2. Rules that apply whatever the method
- One record per student per day: `unique(tenant_id, enrollment_id, date)`. Later scans the same day **update check-in/out**, not create duplicates.
- First scan = arrival (Present, or Late if after cut-off); optional second scan = departure.
- Approved leave (from the Leave Applications flow) auto-marks **On Leave**.
- Holidays from the calendar: no attendance expected; used for "sandwich day" rules on staff.
- Every change is audited (`marked_by`, `source`, `marked_at`, old → new in `audit_log`).
- Students not scanned by the cut-off time → teacher gets a "still unmarked" list to confirm absent (scans can fail; never auto-absent silently).

## 3. Staff attendance
- Methods: manual, card/QR, biometric (same device integration), self check-in from phone (optional, with geofence later)
- Per-staff shift (start/end); falls back to school timings
- Computes: hours worked, late minutes, half-day, leave, absent; sandwich days
- Feeds salary: late fines / deductions (rules configurable per school)

## 4. Data model additions (to DB-ARCHITECTURE)
| Table | Columns |
|---|---|
| `student_attendance` | + `check_in_at`, `check_out_at`, `period_no` (NULL = day-wise), `device_id` |
| `attendance_settings` | branch_id, enabled_methods text[], default_method, mode (day/period), start_time, late_after_min, half_day_after_min, edit_window, notify_absent, notify_late |
| `attendance_devices` | id, branch_id, kind (biometric/scanner/tablet), serial, api_key_hash, last_seen_at |
| `device_user_map` | device_id, device_user_no, person_type (student/staff), person_id |
| `face_templates` | person_type, person_id, embedding (encrypted), consent_at |
| `id_cards` | person_type, person_id, qr_token (random, revocable), issued_at |

QR codes carry a random token, never the raw student ID, so a lost card can be revoked and reissued.

## 4a. Teacher marks in class → parents notified (decided 2026-12-22, Phase 1)

Primary Phase-1 flow: the teacher marks attendance **manually in each class from our school app (PWA)**, and **every parent gets a notification**:

| Teacher marked | Parent receives |
|---|---|
| Present | "Ahmed has reached school. Today's attendance is marked: Present (8:05 AM)." |
| Late | "Ahmed reached school late today (8:40 AM)." |
| Absent | "Ahmed is absent today (not in class at attendance time). Please contact the school if this is wrong." |
| On Leave | no alert (leave already approved), or a short confirmation |

Rules:
1. Notifications go out when the teacher taps **Save**, not on each tap.
2. **Undo window** (default 5 min, configurable): alerts are queued briefly so a wrong tap can be fixed before a parent gets a false "absent".
3. If the teacher later corrects a status, the parent gets a correction: "Update: Ahmed is marked Present."
4. Only one arrival/absent alert per child per day (period-wise mode still sends one daily alert, plus optional "missed period" alerts).
5. All guardians linked to the child receive it (`student_guardians`); siblings are separate messages.
6. Channels: **push (free)** by default; **WhatsApp** via the school's own Meta API if enabled. A school can pick e.g. absent → push + WhatsApp, present → push only, to control WhatsApp cost.
7. Parent can mute "present" alerts in their notification settings; "absent" alerts cannot be muted.
8. Messages in English or Urdu per parent's language setting.

Implementation: on save → write `student_attendance` rows → enqueue `notifications` rows with `send_after = now() + undo_window` → worker sends via push/WhatsApp → status per message (sent/failed) visible to admin.

## 5. Parent side
- Push/WhatsApp: "Ahmed arrived 7:52" / "Ahmed is absent today"
- Monthly calendar + percentage
- Apply for leave → shows as On Leave once approved
