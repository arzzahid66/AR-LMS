import { describe, expect, it } from "vitest";
import { challanPdfHref, monthGrid, monthParam, pageCount, pageParam, parentPdfErrorKey, pickChild, shiftMonth } from "./views";

describe("parent screens", () => {
  it("falls back to the parent's own first child for an id that is not theirs", () => {
    const kids = [{ id: "a" }, { id: "b" }];
    expect(pickChild(kids, "b")?.id).toBe("b");
    expect(pickChild(kids, "someone-else")?.id).toBe("a");
    expect(pickChild(kids, undefined)?.id).toBe("a");
    expect(pickChild([], "a")).toBeUndefined();
  });

  it("moves between months across a year end", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
  });

  it("lays a month out from Monday", () => {
    expect(monthGrid("2026-12")).toMatchObject({ lead: 1 }); // 1 December 2026 is a Tuesday
    expect(monthGrid("2026-12").dates).toHaveLength(31);
    expect(monthGrid("2028-02").dates.at(-1)).toBe("2028-02-29");
  });

  it("accepts only plain months and pages from the address bar", () => {
    expect(monthParam("2026-12")).toBe("2026-12");
    for (const bad of ["2026-13", "2026-1", "x", undefined]) expect(monthParam(bad)).toBeUndefined();
    expect(pageParam("3")).toBe(3);
    for (const bad of ["0", "-1", "1e3", "1000", undefined]) expect(pageParam(bad)).toBe(1);
    expect(pageCount(0, 24)).toBe(1);
    expect(pageCount(25, 24)).toBe(2);
  });

  it("explains a busy or failed PDF", () => {
    expect(parentPdfErrorKey(429)).toBe("pp.pdf.running");
    expect(parentPdfErrorKey(503)).toBe("pp.pdf.busy");
    expect(parentPdfErrorKey(502)).toBe("pdf.err.failed");
    expect(challanPdfHref("a b", "c")).toBe("/parent/fees/pdf?child=a+b&challan=c");
  });
});
