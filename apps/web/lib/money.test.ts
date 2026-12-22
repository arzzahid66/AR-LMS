import { describe, expect, it } from "vitest";
import { formatRupees, parseRupees } from "./money";

describe("formatRupees", () => {
  it("formats whole rupees with thousands separators", () => {
    expect(formatRupees(125000)).toBe("Rs 1,250");
    expect(formatRupees(0)).toBe("Rs 0");
    expect(formatRupees(100)).toBe("Rs 1");
    expect(formatRupees(150000000)).toBe("Rs 1,500,000");
  });

  it("shows paisa only when there is a remainder", () => {
    expect(formatRupees(125050)).toBe("Rs 1,250.50");
    expect(formatRupees(5)).toBe("Rs 0.05");
  });

  it("handles negative amounts (reversals)", () => {
    expect(formatRupees(-5000)).toBe("-Rs 50");
    expect(formatRupees(BigInt(-125050))).toBe("-Rs 1,250.50");
  });

  it("accepts bigint beyond the safe number range", () => {
    expect(formatRupees(BigInt("900719925474099100"))).toBe("Rs 9,007,199,254,740,991");
  });

  it("rejects non-integer numbers", () => {
    expect(() => formatRupees(12.5)).toThrow(RangeError);
    expect(() => formatRupees(Number.NaN)).toThrow(RangeError);
  });
});

describe("parseRupees", () => {
  it("turns typed rupees into whole paisa", () => {
    expect(parseRupees("1250")).toBe(125000);
    expect(parseRupees("1,250")).toBe(125000);
    expect(parseRupees(" 1250.5 ")).toBe(125050);
    expect(parseRupees("0.05")).toBe(5);
  });

  it("rejects anything that is not a plain amount", () => {
    for (const bad of ["", "abc", "-50", "12.345", "1e3", "Rs 50"]) expect(parseRupees(bad)).toBeNull();
  });
});
