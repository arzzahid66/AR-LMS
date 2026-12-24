import { describe, expect, it } from "vitest";
import { amountOff, discountOutcome, discountSchema, readPercent } from "./discount";

describe("amountOff", () => {
  it("percent rounds down to a whole paisa", () => {
    expect(amountOff("percent", 10, 333333)).toBe(33333);
    expect(amountOff("percent", 33, 1)).toBe(0);
    expect(amountOff("percent", 100, 150050)).toBe(150050);
    expect(amountOff("percent", 99, 99_999_999_999)).toBe(98_999_999_999);
  });
  it("fixed is never more than the charge; a waiver is the whole charge", () => {
    expect(amountOff("fixed", 50000, 30000)).toBe(30000);
    expect(amountOff("fixed", 50000, 80000)).toBe(50000);
    expect(amountOff("waiver", null, 80000)).toBe(80000);
  });
});

describe("discountOutcome", () => {
  it("at the limit applies at once, one step above waits", () => {
    expect(discountOutcome("percent", 10, 100000, 10)).toBe("now");
    expect(discountOutcome("percent", 11, 100000, 10)).toBe("approval");
    expect(discountOutcome("fixed", 10000, 100000, 10)).toBe("now");
    expect(discountOutcome("fixed", 10001, 100000, 10)).toBe("approval");
  });
  it("limit 0 needs approval for everything", () => {
    expect(discountOutcome("percent", 1, 100000, 0)).toBe("approval");
    expect(discountOutcome("fixed", 1, 100000, 0)).toBe("approval");
  });
  it("a waiver counts as 100%", () => {
    expect(discountOutcome("waiver", null, 100000, 99)).toBe("approval");
    expect(discountOutcome("waiver", null, null, 100)).toBe("now");
  });
  it("fixed depends on the class fee", () => {
    expect(discountOutcome("fixed", 100, null, 100)).toBe("approval");
    expect(discountOutcome("fixed", 100, undefined, 100)).toBe("unknown");
  });
});

describe("input", () => {
  it("percent is a whole number 1 to 100", () => {
    expect(readPercent(" 25 ")).toBe(25);
    for (const bad of ["0", "101", "10.5", "-1", "", "۱۰", "1e1"]) expect(readPercent(bad), bad).toBeNull();
  });
  it("matches the API rules", () => {
    const ok = {
      student_id: "3f2b8c1a-9d4e-4a6b-8c2d-1e5f7a9b0c3d",
      fee_head_id: "3f2b8c1a-9d4e-4a6b-8c2d-1e5f7a9b0c3e",
      type: "percent",
      value: 100,
      first_period: "2026-12",
      last_period: "2026-12",
      reason: "Sibling",
    };
    expect(discountSchema.safeParse(ok).success).toBe(true);
    expect(discountSchema.safeParse({ ...ok, value: 101 }).success).toBe(false);
    expect(discountSchema.safeParse({ ...ok, type: "waiver" }).success).toBe(false);
    expect(discountSchema.safeParse({ ...ok, type: "waiver", value: null }).success).toBe(true);
    expect(discountSchema.safeParse({ ...ok, value: null }).success).toBe(false);
    expect(discountSchema.safeParse({ ...ok, last_period: "2026-11" }).success).toBe(false);
    expect(discountSchema.safeParse({ ...ok, reason: "   " }).success).toBe(false);
  });
});

describe("own_auto_approval", () => {
  it("says a request within the limit waits when the caller set the limit", () => {
    expect(discountOutcome("percent", 5, 100000, 10, false)).toBe("own");
    expect(discountOutcome("fixed", 100, undefined, 10, false)).toBe("own");
    expect(discountOutcome("percent", 11, 100000, 10, false)).toBe("approval");
    expect(discountOutcome("percent", 5, 100000, 0, false)).toBe("approval");
    expect(discountOutcome("percent", 5, 100000, 10, true)).toBe("now");
  });
});
