import { describe, expect, it } from "vitest";
import { collectedPercent, query, quickRanges, readMonth, readPage, readRange, reportPath } from "@/lib/fee-desk/report";

describe("readRange", () => {
  const today = "2026-12-24";
  it("uses today for empty boxes", () => {
    expect(readRange(undefined, "", today)).toEqual({ ok: true, from: today, to: today });
  });
  it("refuses wrong dates, wrong order and more than 366 days", () => {
    expect(readRange("2026-02-30", today, today)).toMatchObject({ ok: false, error: "date" });
    expect(readRange("24/12/2026", today, today)).toMatchObject({ ok: false, error: "date" });
    expect(readRange("2026-12-25", today, today)).toMatchObject({ ok: false, error: "order" });
    expect(readRange("2024-01-01", "2024-12-31", today)).toMatchObject({ ok: true }); // 366 days
    expect(readRange("2024-01-01", "2025-01-01", today)).toMatchObject({ ok: false, error: "long" });
  });
});

describe("quickRanges", () => {
  const ranges = (today: string) => quickRanges(today).map((r) => [r.from, r.to]);
  it("gives today, this month so far and the whole last month", () => {
    expect(ranges("2026-03-05")).toEqual([
      ["2026-03-05", "2026-03-05"],
      ["2026-03-01", "2026-03-05"],
      ["2026-02-01", "2026-02-28"],
    ]);
  });
  it("crosses the year", () => {
    expect(ranges("2026-01-01")[2]).toEqual(["2025-12-01", "2025-12-31"]);
  });
});

describe("report values", () => {
  it("rounds the collected percent down, with integer math", () => {
    expect(collectedPercent(999999, 1000000)).toBe(99);
    expect(collectedPercent(100, 100)).toBe(100);
    expect(collectedPercent(0, 0)).toBeNull();
    expect(collectedPercent(9_000_000_000_000_000, 9_000_000_000_000_001)).toBe(99);
  });
  it("reads the month and page", () => {
    expect(readMonth("2026-13", "2026-12")).toBe("2026-12");
    expect(readMonth("2026-01", "2026-12")).toBe("2026-01");
    expect(readPage("0")).toBe(1);
    expect(readPage("abc")).toBe(1);
    expect(readPage("3")).toBe(3);
  });
  it("builds links without empty values", () => {
    expect(query({ from: "2026-01-01", to: undefined, class_id: "" })).toBe("from=2026-01-01");
    expect(reportPath("collection")).toBe("/admin/fees/reports");
    expect(reportPath("fee-list")).toBe("/admin/fees/reports/fee-list");
  });
});
