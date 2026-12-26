import { describe, expect, it } from "vitest";
import { attendanceErrorKey } from "@/lib/roll-call/errors";
import { hasEdits, isoDate, isoMonth, records, saveSchema, statusFor, tally, unsavedCount, type Status } from "@/lib/roll-call/sheet";

const id = (n: number) => `00000000-0000-7000-8000-00000000000${n}`;
const fresh = [1, 2, 3].map((n) => ({ enrollment_id: id(n), status: null as Status | null }));
const saved = [
  { enrollment_id: id(1), status: "P" as Status },
  { enrollment_id: id(2), status: "A" as Status },
  { enrollment_id: id(3), status: null },
];

describe("marking sheet", () => {
  it("starts everyone as Present, and all of it unsaved but not yet edited", () => {
    expect(tally(fresh, {})).toEqual({ P: 3, A: 0, L: 0, LV: 0, HD: 0 });
    expect(unsavedCount(fresh, {})).toBe(3);
    expect(hasEdits(fresh, {})).toBe(false);
    expect(records(fresh, { [id(2)]: "A" }).map((r) => r.status)).toEqual(["P", "A", "P"]);
  });
  it("counts only real differences on a saved sheet, plus students with no mark yet", () => {
    expect(statusFor(saved[1], {})).toBe("A");
    expect(unsavedCount(saved, {})).toBe(1); // the new student
    expect(unsavedCount(saved, { [id(1)]: "HD" })).toBe(2);
    expect(hasEdits(saved, { [id(1)]: "HD" })).toBe(true);
    expect(hasEdits(saved, { [id(2)]: "A" })).toBe(false); // tapped back to the saved mark
  });
});

describe("input checks", () => {
  it("accepts only real dates and months", () => {
    expect(isoDate("2026-12-23")).toBe("2026-12-23");
    for (const bad of [undefined, "", "2026-02-30", "23-12-2026", "2026-13-01"]) expect(isoDate(bad)).toBeUndefined();
    expect(isoMonth("2026-12")).toBe("2026-12");
    expect(isoMonth("2026-13")).toBeUndefined();
  });
  it("rejects a bad save", () => {
    const ok = { section_id: id(9), date: "2026-12-23", records: records(fresh, {}) };
    expect(saveSchema.safeParse(ok).success).toBe(true);
    for (const bad of [{ records: [] }, { date: "today" }, { section_id: "x" }, { records: [{ enrollment_id: id(1), status: "X" }] }]) {
      expect(saveSchema.safeParse({ ...ok, ...bad }).success).toBe(false);
    }
  });
  it("maps the API's refusals", () => {
    expect(attendanceErrorKey("No current academic session is set")).toBe("rc.err.noSession");
    expect(attendanceErrorKey("date is outside the current session")).toBe("rc.err.outside");
    expect(attendanceErrorKey("a student was already marked for this day in their previous section; reload the sheet")).toBe("rc.err.markedElsewhere");
    expect(attendanceErrorKey("something else")).toBeNull();
  });
});

describe("leave on the sheet", () => {
  const rows = [
    { enrollment_id: "a", status: null, leave: "approved" as const },
    { enrollment_id: "b", status: null, leave: "pending" as const },
    { enrollment_id: "c", status: "P" as const, leave: "approved" as const },
  ];
  it("pre-selects Leave only on an unmarked child with approved leave", () => {
    expect(rows.map((r) => statusFor(r, {}))).toEqual(["LV", "P", "P"]);
  });
  it("counts it as not saved, without asking before leaving", () => {
    expect(unsavedCount(rows, {})).toBe(2);
    expect(hasEdits(rows, {})).toBe(false);
    expect(hasEdits(rows, { a: "P" })).toBe(true);
    expect(records(rows, {})[0]).toEqual({ enrollment_id: "a", status: "LV" });
  });
});
