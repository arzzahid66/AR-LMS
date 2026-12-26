import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { askErrorKey, askSchema, dayCount, decideError, noteSchema, statusParam } from "@/lib/leave/rules";

const t = getT();
const window = { earliest: "2026-12-23", latest: "2027-02-24", maxDays: 30 };
const ask = (from_date: string, to_date: string, reason = "Fever") => {
  const r = askSchema(t, window).safeParse({ from_date, to_date, reason });
  return r.success ? "ok" : r.error.issues.map((i) => `${String(i.path[0])}: ${i.message}`).join("; ");
};

describe("asking for leave", () => {
  it("accepts one day and 30 days inside the window", () => {
    expect(ask("2026-12-23", "2026-12-23")).toBe("ok");
    expect(ask("2026-12-26", "2027-01-24")).toBe("ok");
    expect(dayCount("2026-12-26", "2027-01-24")).toBe(30);
  });
  it("refuses days outside the window, the wrong order and 31 days", () => {
    expect(ask("2026-12-22", "2026-12-23")).toBe("from_date: Choose a day within the dates shown above.");
    expect(ask("2027-02-24", "2027-02-25")).toBe("to_date: Choose a day within the dates shown above.");
    expect(ask("2026-12-28", "2026-12-27")).toBe("to_date: The last day is before the first day.");
    expect(ask("2026-12-26", "2027-01-25")).toBe("to_date: Ask for at most 30 days at a time.");
    expect(ask("", "")).toContain("from_date: Choose a date.");
  });
  it("counts the reason as the API does: trimmed, in characters", () => {
    expect(ask("2026-12-26", "2026-12-26", "  ab  ")).toContain("reason:");
    expect(ask("2026-12-26", "2026-12-26", "\u{1F912}".repeat(500))).toBe("ok");
    expect(ask("2026-12-26", "2026-12-26", "a".repeat(501))).toContain("reason:");
  });
  it("needs a note to reject", () => {
    expect(noteSchema(t).safeParse("   ").success).toBe(false);
    expect(noteSchema(t).safeParse(" Exams ").data).toBe("Exams");
  });
});

describe("the API's refusals", () => {
  it("are said in plain words", () => {
    expect(askErrorKey(429, "too many requests today; try tomorrow")).toBe("lv.err.dayLimit");
    expect(askErrorKey(409, "these days overlap another waiting or approved request for this child")).toBe("lv.err.overlap");
    expect(askErrorKey(409, "too many requests are waiting for the school already")).toBe("lv.err.waiting");
    expect(askErrorKey(422, "choose days from 2026-12-23 to 2027-02-24")).toBe("lv.err.range");
  });
  it("say when the screen has to be reloaded", () => {
    expect(decideError(409, "this request was changed by someone else; reload it")).toEqual({ key: "lv.err.stale", reload: true });
    expect(decideError(403, "you cannot decide about your own child")).toEqual({ key: "lv.own", reload: true });
    expect(decideError(409, "these days overlap another waiting or approved request for this child")).toEqual({ key: "lv.err.schoolOverlap", reload: false });
    expect(statusParam("approved")).toBe("approved");
    expect(statusParam("nope")).toBeUndefined();
  });
});
