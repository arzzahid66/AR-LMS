# Handoff: M3 attendance alerts to parents (Web Push)

- **Milestone:** M3 (attendance + parent alerts)
- **Branch:** feature/m3-attendance-alerts (on feature/m5-parent-views), worktree `.claude/worktrees/m5-parent`
- **Feature flag:** new `attendance_alerts` (starts off for all schools); also needs `parent_portal` and module `attendance`
- **Goal (one line):** the teacher saves attendance and, after the undo window, the parent's phone shows the child's status.
- **Status:** backend ☐ · security ☐ · frontend ☐ · pwa-mobile ☐ · qa ☐ · owner ☐

## Scope (lead, 2026-12-26; RULES attendance section, docs/ATTENDANCE.md 4a)
**When a student sheet is saved (teacher or office), for today only (Asia/Karachi):**
1. Every linked guardian with an active login gets one alert per child per day: present ("reached school, attendance marked"), late, half day, or absent. On leave: no alert.
2. Alerts are queued in the same transaction as the attendance rows and sent after the undo window (per school, default 5 minutes). A change inside the window sends only the last status. A change after sending sends one "correction" with the new status; saving the same status again sends nothing. Changed to leave or cleared after sending: a correction too.
3. Saving attendance must never fail or get slower because push is down: the API only writes rows, the worker sends.
4. At send time the worker checks again: flag, modules, school active, login active, guardian still linked, not muted. A queue older than the same day is dropped as expired, never sent late (worker down overnight).
5. A temporary push failure is retried with growing waits a few times the same day; 404/410 removes the subscription. Two workers never send one alert twice.

**Parent:** a card on More (and once on Home) to turn on alerts on this phone, with plain texts for: blocked in the browser, not supported, iPhone needs "Add to Home Screen" first; a switch to mute present alerts (late, half day and absent cannot be muted: RULES). Several phones per parent. Tapping an alert opens that child's attendance page. Signing out stops alerts on that phone; the next person signing in on it never gets the former parent's alerts.
**Office (`attendance.view`, own branches):** for a day: how many alerts are waiting, sent, failed, and parents not reachable (no login / no phone turned on), and a list of the children behind failed and not reachable. **School settings right:** undo window 0-30 minutes.

**Rules**
- Web Push with VAPID by the current docs of the chosen library; a private key only in the environment, never in the database, logs or browser. One platform key pair is fine.
- The push address comes from the browser, so the server must only ever call known push services over https (allow-list of hosts, no redirects, short time limit): no SSRF.
- Text on the lock screen: child's first name, status, school name and icon (school brand, not ours). No fees, phone numbers, class or reasons. Endpoints and keys are never returned by the API or logged.
- New tables: tenant_id, RLS enable + force, composite keys, audit columns + trigger where people edit; leak test. The worker sends per school inside that school's tenant context, as the fee check does.
- One school with thousands of alerts at 8 am must not delay the others: small batches per school in turns, bounded parallel sends, no DB connection held during a push call.
- Notification sending lives in core or its own module, so fees and announcements can use it later, but nothing for them is built now.

**Out of scope:** WhatsApp, SMS, e-mail, fee alerts, announcements, staff alerts, inbox of old alerts, chat, offline attendance, per-child mute.
