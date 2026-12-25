import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { shiftSchema } from "@/lib/students/schemas";
import { duration } from "@/lib/staff-attendance/format";
import { allPresent, change, isConflict, isDirty, problem, records, saveSchema, staffErrorKey, suggestedLate, valueFor, type StaffRow } from "@/lib/staff-attendance/sheet";

const id = (n: number) => `00000000-0000-7000-8000-00000000000${n}`;
const row = (n: number, over: Partial<StaffRow> = {}): StaffRow => ({
  staff_id: id(n),
  employee_no: `EMP-${n}`,
  name: `Person ${n}`,
  designation: null,
  active: true,
  is_self: false,
  shift_start: "08:00:00",
  shift_end: "14:00:00",
  status: null,
  check_in: null,
  check_out: null,
  note: null,
  late_minutes: null,
  worked_minutes: null,
  version: null,
  marked_by_name: null,
  marked_at: null,
  ...over,
});
const saved = row(2, { status: "A", note: "sick", version: 1 });

describe("staff sheet", () => {
  it("marks nobody until asked; All present keeps exceptions and saved marks", () => {
    const rows = [row(1), saved, row(3)];
    expect(records(rows, {})).toEqual([]);
    const edits = allPresent(rows, change(rows[2], {}, { status: "LV" }));
    expect(rows.map((r) => valueFor(r, edits).status)).toEqual(["P", "A", "LV"]);
    expect(records(rows, edits).map((r) => [r.staff_id, r.status, r.version])).toEqual([[id(1), "P", null], [id(3), "LV", null]]);
  });
  it("sends no times for absent or leave, and is clean when tapped back to the saved entry", () => {
    const typed = change(row(1), {}, { status: "A", check_in: "08:10", check_out: "13:00", note: "  " });
    expect(records([row(1)], typed)[0]).toMatchObject({ check_in: null, check_out: null, note: null });
    let edits = change(saved, {}, { status: "P" });
    expect(isDirty(saved, edits)).toBe(true);
    edits = change(saved, edits, { status: "A" });
    expect(isDirty(saved, edits)).toBe(false);
  });
  it("suggests late only from a shift start and a check-in, and never decides", () => {
    const v = (check_in: string, status: "P" | "L" | null = null) => ({ status, check_in, check_out: "", note: "", base: null });
    expect(suggestedLate(row(1), v("08:12"))).toBe(12);
    expect(suggestedLate(row(1), v("08:12", "P"))).toBe(12);
    expect(suggestedLate(row(1), v("08:12", "L"))).toBeNull();
    expect(suggestedLate(row(1), v("08:00"))).toBeNull();
    expect(suggestedLate(row(1, { shift_start: null }), v("09:00"))).toBeNull();
  });
  it("needs a status and times in order", () => {
    expect(problem(valueFor(row(1), change(row(1), {}, { note: "x" })))).toBe("status");
    expect(problem(valueFor(row(1), change(row(1), {}, { status: "P", check_in: "09:00", check_out: "08:00" })))).toBe("order");
    expect(problem(valueFor(row(1), change(row(1), {}, { status: "P", check_in: "09:00" })))).toBeNull();
  });
  it("sees a record saved by someone else since the typing started", () => {
    const edits = change(row(1), {}, { status: "P" });
    const newer = row(1, { status: "A", version: 1 });
    expect(isConflict(row(1), edits)).toBe(false);
    expect(isConflict(newer, edits)).toBe(true);
    expect(records([newer], edits)[0].version).toBeNull(); // the API would refuse it: never a silent overwrite
    expect(isConflict(newer, change(newer, edits, { base: 1 }))).toBe(false); // "Keep my entry"
  });
  it("applies the API's rules before sending and maps its refusals", () => {
    const rows = [row(1)];
    const ok = { branch_id: id(9), date: "2026-12-23", reason: null, records: records(rows, change(rows[0], {}, { status: "P", check_in: "08:00" })) };
    expect(saveSchema.safeParse(ok).success).toBe(true);
    for (const bad of [{ records: [] }, { date: "today" }, { records: [{ ...ok.records[0], status: "A" }] }, { records: [{ ...ok.records[0], check_in: "25:00" }] }]) {
      expect(saveSchema.safeParse({ ...ok, ...bad }).success).toBe(false);
    }
    expect(staffErrorKey("someone else changed these records; reload the sheet")).toBe("sta.err.stale");
    expect(staffErrorKey("only today's attendance can be changed")).toBe("rc.err.pastDay");
    expect(staffErrorKey("date is before the current session")).toBe("sta.err.beforeSession");
    expect(staffErrorKey("something else")).toBeNull();
  });
  it("checks shift times and words durations", () => {
    const shift = shiftSchema(getT());
    expect(shift.safeParse({ shift_start: "08:00", shift_end: "14:00" }).success).toBe(true);
    expect(shift.safeParse({ shift_start: "", shift_end: "" }).success).toBe(true);
    expect(shift.safeParse({ shift_start: "14:00", shift_end: "08:00" }).success).toBe(false);
    expect([duration(getT(), 5), duration(getT(), 75)]).toEqual(["5 min", "1 h 15 min"]);
  });
});
