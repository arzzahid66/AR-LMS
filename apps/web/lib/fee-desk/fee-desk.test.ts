import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extraPermissions, groupPermissions } from "@/lib/school/permissions";
import { amountInput, readAmount } from "./amount";
import { clearAllAttempts, clearAttempt, hasAttempt, keepAttempt, newKey, parseAttempt, readAttempt } from "./attempt";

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

describe("stored attempt", () => {
  const attempt = { student_id: "s1", amount_minor: 100, method: "cash", reference: null, idempotency_key: "k1" } as const;
  const stored = (owner: string, student = "s1") => parseAttempt(readAttempt(owner, student), student);
  beforeEach(() => {
    const data: Record<string, string> = {};
    const storage = {
      getItem: (k: string) => data[k] ?? null,
      setItem(k: string, v: string) {
        Object.defineProperty(storage, k, { value: v, enumerable: true, configurable: true });
        data[k] = v;
      },
      removeItem(k: string) {
        delete (storage as Record<string, unknown>)[k];
        delete data[k];
      },
    };
    vi.stubGlobal("sessionStorage", storage);
  });
  afterEach(() => {
    clearAllAttempts();
    vi.unstubAllGlobals();
  });

  it("gives back the exact body, only to the same school, user and student", () => {
    keepAttempt("a:u1", attempt);
    expect(stored("a:u1")).toEqual(attempt);
    expect(stored("a:u2")).toBeNull();
    expect(stored("b:u1")).toBeNull();
    expect(stored("a:u1", "s2")).toBeNull();
  });

  it("is gone once cleared, and sign-out clears everyone's", () => {
    keepAttempt("a:u1", attempt);
    clearAttempt("a:u1", "s1", "k1");
    expect(stored("a:u1")).toBeNull();
    keepAttempt("a:u1", attempt);
    keepAttempt("b:u2", attempt);
    sessionStorage.setItem("other", "1");
    clearAllAttempts();
    expect([stored("a:u1"), stored("b:u2"), sessionStorage.getItem("other")]).toEqual([null, null, "1"]);
  });

  it("is not cleared by the answer to another attempt", () => {
    keepAttempt("a:u1", { ...attempt, idempotency_key: "k2" });
    clearAttempt("a:u1", "s1", "k1");
    expect(stored("a:u1")?.idempotency_key).toBe("k2");
  });

  it("keeps the time, and still reads an attempt stored without a usable one", () => {
    const made_at = "2026-12-24T05:30:00.000Z";
    expect(parseAttempt(JSON.stringify({ ...attempt, made_at }), "s1")?.made_at).toBe(made_at);
    expect(parseAttempt(JSON.stringify(attempt), "s1")).toEqual(attempt);
    for (const bad of ["yesterday", 5, null]) expect(parseAttempt(JSON.stringify({ ...attempt, made_at: bad }), "s1"), String(bad)).toEqual(attempt);
  });

  it("knows whether this user, and no other, has an unanswered one", () => {
    expect(hasAttempt("a:u1")).toBe(false);
    keepAttempt("a:u1", attempt);
    expect([hasAttempt("a:u1"), hasAttempt("a:u2"), hasAttempt("b:u1")]).toEqual([true, false, false]);
  });

  it("survives a browser that refuses storage", () => {
    const refuse = () => {
      throw new Error("denied");
    };
    vi.stubGlobal("sessionStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
    keepAttempt("a:u1", attempt);
    expect(stored("a:u1")).toEqual(attempt);
    clearAttempt("a:u1", "s1", "k1");
    expect(stored("a:u1")).toBeNull();
  });

  it("ignores text that is not an attempt", () => {
    for (const bad of ["", "x", "null", JSON.stringify({ ...attempt, student_id: "s2" }), JSON.stringify({ ...attempt, amount_minor: 1.5 }), JSON.stringify({ ...attempt, method: "gold" })]) {
      expect(parseAttempt(bad, "s1"), bad).toBeNull();
    }
  });

  it("makes UUID v4 keys", () => {
    expect(newKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("role editor", () => {
  it("keeps every fee right: two columns, the rest as their own boxes", () => {
    const keys = ["fees.view", "fees.manage", "fees.reverse", "fees.waive", "fees.approve"];
    expect(groupPermissions(keys)).toEqual([{ area: "fees", labelKey: "sch.area.fees", view: "fees.view", manage: "fees.manage" }]);
    expect(extraPermissions(keys).map((x) => x.key)).toEqual(["fees.reverse", "fees.waive", "fees.approve"]);
  });
});
