import { describe, expect, it } from "vitest";
import { groupPermissions } from "@/lib/school/permissions";
import { amountInput, readAmount } from "./amount";
import { attemptKey, newKey, type Attempts } from "./attempt";

describe("readAmount", () => {
  it("turns typed rupees into exact paisa", () => {
    expect(readAmount("1,500")).toEqual({ ok: true, minor: 150000 });
    expect(readAmount("1500.5")).toEqual({ ok: true, minor: 150050 });
    expect(readAmount("1500.50")).toEqual({ ok: true, minor: 150050 });
    expect(readAmount(" 0.29 ")).toEqual({ ok: true, minor: 29 });
    expect(readAmount("1,50,000")).toEqual({ ok: true, minor: 15000000 });
    expect(readAmount("0", { allowZero: true })).toEqual({ ok: true, minor: 0 });
  });

  it("says why it refuses", () => {
    const why = (text: string) => {
      const a = readAmount(text);
      return a.ok ? a.minor : a.error;
    };
    expect(why("1500.505")).toBe("decimals");
    expect(why("-50")).toBe("negative");
    expect(why("۱۵۰۰")).toBe("digits"); // Urdu digits
    expect(why("١٥٠٠")).toBe("digits"); // Arabic-Indic digits
    expect(why("")).toBe("empty");
    expect(why("0.00")).toBe("zero");
    for (const bad of ["abc", "1e3", "1,5", "15,00", "Rs 50", "1500.", "1000000000"]) expect(why(bad)).toBe("invalid");
  });

  it("round trips through the input text", () => {
    for (const n of [0, 5, 29, 100, 150000, 150050, 99999999999]) {
      expect(readAmount(amountInput(n), { allowZero: true })).toEqual({ ok: true, minor: n });
    }
  });
});

describe("attemptKey", () => {
  it("keeps one key per amount and method until cleared", () => {
    const attempts: Attempts = new Map();
    const first = attemptKey(attempts, "s1", 100, "cash");
    expect(attemptKey(attempts, "s1", 100, "cash")).toBe(first);
    expect(attemptKey(attempts, "s1", 200, "cash")).not.toBe(first);
    expect(attemptKey(attempts, "s1", 100, "bank")).not.toBe(first);
    expect(attemptKey(attempts, "s2", 100, "cash")).not.toBe(first);
    expect(attemptKey(attempts, "s1", 100, "cash")).toBe(first); // back to the first try: same key
    attempts.clear(); // success
    expect(attemptKey(attempts, "s1", 100, "cash")).not.toBe(first);
  });

  it("makes UUID v4 keys", () => {
    expect(newKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("role editor", () => {
  it("keeps fees.reverse beside view and manage", () => {
    expect(groupPermissions(["fees.view", "fees.manage", "fees.reverse"])).toEqual([
      { area: "fees", labelKey: "sch.area.fees", view: "fees.view", manage: "fees.manage", reverse: "fees.reverse" },
    ]);
  });
});
