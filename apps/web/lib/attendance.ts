// Attendance rules for the prototype (RULES R7, docs/ATTENDANCE.md §2 and §4a). Pure functions.
// - One record per student per day: saving again updates the record, never adds a second one.
// - Everyone starts Present, but students the teacher did not tap must be confirmed before the first save.
// - Parent alerts wait for an undo window (default 5 minutes); undo restores the earlier marks and cancels them.
// - A correction after save changes only the students whose mark changed and queues an "update" alert for them.
// Planned: the API + a notifications worker do this; the UI only shows results.

import type {
  AttendanceLedger,
  AttendanceNotification,
  AttendanceRecord,
  AttendanceSave,
  AttendanceStatus,
} from "@/mocks/school-types";

export const UNDO_WINDOW_MS = 5 * 60 * 1000;

/** What the teacher can tap. "leave" comes from approved leave applications, not from this screen. */
export const TEACHER_STATUSES: AttendanceStatus[] = ["present", "absent", "late"];

export type DraftMark = { status: AttendanceStatus; touched: boolean };
export type Draft = Record<string, DraftMark>;

export function recordFor(ledger: AttendanceLedger, studentId: string, date: string): AttendanceRecord | undefined {
  return ledger.attendance.find((r) => r.student_id === studentId && r.date === date);
}

/** Saved marks when the class/day was saved before (a correction), else everyone Present and not yet touched. */
export function startDraft(ledger: AttendanceLedger, studentIds: string[], date: string): { draft: Draft; isCorrection: boolean } {
  const draft: Draft = {};
  let saved = 0;
  for (const id of studentIds) {
    const record = recordFor(ledger, id, date);
    if (record) saved++;
    draft[id] = record ? { status: record.status, touched: true } : { status: "present", touched: false };
  }
  return { draft, isCorrection: saved > 0 };
}

export function mark(draft: Draft, studentId: string, status: AttendanceStatus): Draft {
  return { ...draft, [studentId]: { status, touched: true } };
}

/** Students still on the default Present that the teacher never tapped. */
export function untouched(draft: Draft): string[] {
  return Object.entries(draft)
    .filter(([, m]) => !m.touched)
    .map(([id]) => id);
}

export function counts(draft: Draft): Record<AttendanceStatus, number> {
  const result: Record<AttendanceStatus, number> = { present: 0, absent: 0, late: 0, leave: 0 };
  for (const m of Object.values(draft)) result[m.status]++;
  return result;
}

/**
 * Save a class's marks for a day. Throws when untouched students are not confirmed (never save
 * a default silently). Returns the new ledger; earlier records for the same student and day are replaced.
 */
export function saveAttendance(
  ledger: AttendanceLedger,
  input: {
    sectionId: string;
    date: string;
    draft: Draft;
    confirmedDefaults: boolean;
    markedBy: string;
    at: Date;
    newId: () => string;
  },
): { ledger: AttendanceLedger; save: AttendanceSave } {
  if (untouched(input.draft).length > 0 && !input.confirmedDefaults) {
    throw new Error("unmarked students must be confirmed before saving");
  }
  const at = input.at.toISOString();
  const sendAfter = new Date(input.at.getTime() + UNDO_WINDOW_MS).toISOString();
  const before: AttendanceRecord[] = [];
  const changed: AttendanceRecord[] = [];
  const notifications: AttendanceNotification[] = [];

  for (const [studentId, m] of Object.entries(input.draft)) {
    const old = recordFor(ledger, studentId, input.date);
    if (old && old.status === m.status) continue; // unchanged: no new row, no alert
    if (old) before.push(old);
    changed.push({ student_id: studentId, date: input.date, status: m.status, source: "manual", marked_by: input.markedBy, marked_at: at });
    // Approved leave gets no alert; a changed mark gets an "update".
    if (old || m.status !== "leave") {
      notifications.push({
        id: input.newId(),
        student_id: studentId,
        date: input.date,
        kind: old ? "update" : (m.status as Exclude<AttendanceStatus, "leave">),
        status: m.status,
        send_after: sendAfter,
        cancelled: false,
      });
    }
  }

  const changedIds = new Set(changed.map((r) => r.student_id));
  const save: AttendanceSave = {
    id: input.newId(),
    section_id: input.sectionId,
    date: input.date,
    saved_at: at,
    student_ids: [...changedIds],
    before,
    notification_ids: notifications.map((n) => n.id),
    undone: false,
  };
  return {
    save,
    ledger: {
      attendance: [...ledger.attendance.filter((r) => !(r.date === input.date && changedIds.has(r.student_id))), ...changed],
      notifications: [...ledger.notifications, ...notifications],
      attendance_saves: [...ledger.attendance_saves, save],
    },
  };
}

export function undoMsLeft(save: AttendanceSave, now: Date): number {
  if (save.undone) return 0;
  return Math.max(0, new Date(save.saved_at).getTime() + UNDO_WINDOW_MS - now.getTime());
}

/** Put the earlier marks back and cancel the queued alerts. Only inside the undo window. */
export function undoSave(ledger: AttendanceLedger, saveId: string, now: Date): AttendanceLedger {
  const save = ledger.attendance_saves.find((s) => s.id === saveId);
  if (!save) throw new Error("save not found");
  if (undoMsLeft(save, now) <= 0) throw new Error("the undo window has passed");
  const ids = new Set(save.student_ids);
  const cancel = new Set(save.notification_ids);
  return {
    attendance: [...ledger.attendance.filter((r) => !(r.date === save.date && ids.has(r.student_id))), ...save.before],
    notifications: ledger.notifications.map((n) => (cancel.has(n.id) ? { ...n, cancelled: true } : n)),
    attendance_saves: ledger.attendance_saves.map((s) => (s.id === saveId ? { ...s, undone: true } : s)),
  };
}

export function notificationState(n: AttendanceNotification, now: Date): "cancelled" | "queued" | "sent" {
  if (n.cancelled) return "cancelled";
  return now.getTime() >= new Date(n.send_after).getTime() ? "sent" : "queued";
}

/** Share of school days marked present or late (leave days are left out). */
export function presentPercent(records: AttendanceRecord[]): number | null {
  const counted = records.filter((r) => r.status !== "leave");
  if (counted.length === 0) return null;
  return Math.round((counted.filter((r) => r.status !== "absent").length / counted.length) * 100);
}
