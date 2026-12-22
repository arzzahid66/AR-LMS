import { describe, expect, it } from "vitest";
import {
  UNDO_WINDOW_MS,
  counts,
  mark,
  notificationState,
  presentPercent,
  saveAttendance,
  startDraft,
  undoMsLeft,
  undoSave,
  untouched,
} from "./attendance";
import type { AttendanceLedger } from "@/mocks/school-types";

const DAY = "2026-12-22";
const IDS = ["s1", "s2", "s3"];
const empty = (): AttendanceLedger => ({ attendance: [], notifications: [], attendance_saves: [] });
let n = 0;
const newId = () => `id-${++n}`;
const at = new Date("2026-12-22T03:05:00Z"); // 08:05 in Pakistan

function firstSave(ledger = empty()) {
  let { draft } = startDraft(ledger, IDS, DAY);
  draft = mark(draft, "s2", "absent");
  return saveAttendance(ledger, { sectionId: "sec", date: DAY, draft, confirmedDefaults: true, markedBy: "teacher", at, newId });
}

describe("default Present needs a confirm", () => {
  it("starts everyone Present and not touched", () => {
    const { draft, isCorrection } = startDraft(empty(), IDS, DAY);
    expect(isCorrection).toBe(false);
    expect(Object.values(draft).every((m) => m.status === "present" && !m.touched)).toBe(true);
    expect(untouched(mark(draft, "s2", "absent"))).toEqual(["s1", "s3"]);
    expect(counts(mark(draft, "s2", "absent"))).toEqual({ present: 2, absent: 1, late: 0, leave: 0 });
  });

  it("refuses to save untouched students without a confirm", () => {
    const { draft } = startDraft(empty(), IDS, DAY);
    expect(() =>
      saveAttendance(empty(), { sectionId: "sec", date: DAY, draft, confirmedDefaults: false, markedBy: "t", at, newId }),
    ).toThrow(/confirmed/);
  });

  it("saves without a confirm once every student was checked", () => {
    let { draft } = startDraft(empty(), IDS, DAY);
    for (const id of IDS) draft = mark(draft, id, "present");
    const { ledger } = saveAttendance(empty(), { sectionId: "sec", date: DAY, draft, confirmedDefaults: false, markedBy: "t", at, newId });
    expect(ledger.attendance).toHaveLength(3);
  });
});

describe("one record per student per day", () => {
  it("saving again for the same day updates, never duplicates", () => {
    const first = firstSave();
    expect(first.ledger.attendance).toHaveLength(3);
    const start = startDraft(first.ledger, IDS, DAY);
    expect(start.isCorrection).toBe(true);
    const draft = mark(start.draft, "s2", "present");
    const second = saveAttendance(first.ledger, { sectionId: "sec", date: DAY, draft, confirmedDefaults: false, markedBy: "t", at, newId });
    expect(second.ledger.attendance).toHaveLength(3);
    expect(second.ledger.attendance.filter((r) => r.student_id === "s2")).toHaveLength(1);
    expect(second.ledger.attendance.find((r) => r.student_id === "s2")?.status).toBe("present");
  });

  it("another day is a separate record", () => {
    const first = firstSave();
    const { draft } = startDraft(first.ledger, IDS, "2026-12-23");
    const next = saveAttendance(first.ledger, { sectionId: "sec", date: "2026-12-23", draft, confirmedDefaults: true, markedBy: "t", at, newId });
    expect(next.ledger.attendance).toHaveLength(6);
  });
});

describe("undo window", () => {
  it("queues one alert per student after the window", () => {
    const { ledger, save } = firstSave();
    expect(ledger.notifications.map((x) => x.kind).sort()).toEqual(["absent", "present", "present"]);
    const n0 = ledger.notifications[0];
    expect(notificationState(n0, new Date(at.getTime() + UNDO_WINDOW_MS - 1))).toBe("queued");
    expect(notificationState(n0, new Date(at.getTime() + UNDO_WINDOW_MS))).toBe("sent");
    expect(undoMsLeft(save, new Date(at.getTime() + 60_000))).toBe(UNDO_WINDOW_MS - 60_000);
  });

  it("undo inside the window restores the earlier state and cancels alerts", () => {
    const { ledger, save } = firstSave();
    const back = undoSave(ledger, save.id, new Date(at.getTime() + UNDO_WINDOW_MS - 1000));
    expect(back.attendance).toHaveLength(0);
    expect(back.notifications.every((x) => x.cancelled)).toBe(true);
    expect(notificationState(back.notifications[0], new Date(at.getTime() + UNDO_WINDOW_MS))).toBe("cancelled");
    expect(() => undoSave(back, save.id, new Date(at.getTime() + 2000))).toThrow(); // already undone
  });

  it("undo after the window is refused", () => {
    const { ledger, save } = firstSave();
    expect(undoMsLeft(save, new Date(at.getTime() + UNDO_WINDOW_MS))).toBe(0);
    expect(() => undoSave(ledger, save.id, new Date(at.getTime() + UNDO_WINDOW_MS))).toThrow(/window/);
  });
});

describe("correction after save", () => {
  it("changes only the corrected student and sends an update for them", () => {
    const first = firstSave();
    const later = new Date(at.getTime() + 30 * 60_000);
    let { draft } = startDraft(first.ledger, IDS, DAY);
    draft = mark(draft, "s2", "late");
    const { ledger, save } = saveAttendance(first.ledger, { sectionId: "sec", date: DAY, draft, confirmedDefaults: false, markedBy: "t", at: later, newId });
    expect(save.student_ids).toEqual(["s2"]);
    expect(save.before.map((r) => r.status)).toEqual(["absent"]);
    const updates = ledger.notifications.filter((x) => x.kind === "update");
    expect(updates).toEqual([expect.objectContaining({ student_id: "s2", status: "late" })]);

    // Undoing the correction puts back the earlier "absent", not "not marked".
    const back = undoSave(ledger, save.id, new Date(later.getTime() + 1000));
    expect(back.attendance.find((r) => r.student_id === "s2")?.status).toBe("absent");
    expect(back.attendance).toHaveLength(3);
  });
});

describe("presentPercent", () => {
  it("counts late as present and leaves out leave days", () => {
    const r = (status: "present" | "absent" | "late" | "leave") => ({ student_id: "s", date: DAY, status, source: "manual" as const, marked_by: "t", marked_at: "" });
    expect(presentPercent([r("present"), r("late"), r("absent"), r("leave")])).toBe(67);
    expect(presentPercent([])).toBeNull();
  });
});
