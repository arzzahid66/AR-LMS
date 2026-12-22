import { describe, expect, it } from "vitest";
import {
  allocate,
  buildChallans,
  challanBalance,
  challanPaid,
  challanStatus,
  challanTotal,
  defaulters,
  monthSummary,
  payableMinor,
  recordPayment,
  reversePayment,
} from "./fees";
import type { FeeChallan, FeeChallanItem, Ledger, Student } from "@/mocks/school-types";

const NOV: FeeChallan = { id: "c-nov", challan_no: "CH-2611-0001", family_id: null, period: "2026-11", issue_date: "2026-11-01", due_date: "2026-11-10" };
const DEC: FeeChallan = { id: "c-dec", challan_no: "CH-2612-0001", family_id: null, period: "2026-12", issue_date: "2026-12-01", due_date: "2026-12-28" };

const line = (id: string, challan_id: string, amount_minor: number, carried: string | null = null): FeeChallanItem => ({
  id,
  challan_id,
  student_id: "s1",
  fee_head_id: carried ? null : "tuition",
  description: carried ? "Previous balance" : "Tuition",
  amount_minor,
  carried_from_challan_id: carried,
});

/** Nov: Rs 3,000, Rs 1,000 paid (Rs 2,000 left). Dec: Rs 3,000 + previous balance line for Nov. */
function ledger(): Ledger {
  return {
    challans: [NOV, DEC],
    items: [line("i1", "c-nov", 300000), line("i2", "c-dec", 300000), line("i3", "c-dec", 200000, "c-nov")],
    payments: [
      { id: "p1", receipt_no: "R-1", method: "cash", amount_minor: 100000, received_at: "2026-11-05T10:00:00+05:00", received_by: "admin", reference: null, reverses_payment_id: null, reason: null },
    ],
    allocations: [{ payment_id: "p1", challan_id: "c-nov", amount_minor: 100000 }],
  };
}

function apply(l: Ledger, rows: { payment: Ledger["payments"][number]; allocations: Ledger["allocations"] }): Ledger {
  return { ...l, payments: [...l.payments, rows.payment], allocations: [...l.allocations, ...rows.allocations] };
}

const pay = (id: string, amount_minor: number) => ({
  id,
  receipt_no: `R-${id}`,
  method: "cash" as const,
  amount_minor,
  received_at: "2026-12-22T10:00:00+05:00",
  received_by: "admin",
  reference: null,
});

describe("balance is computed from allocations", () => {
  it("total excludes previous-balance lines; paid and balance come from allocations", () => {
    const l = ledger();
    expect(challanTotal(l, "c-nov")).toBe(300000);
    expect(challanTotal(l, "c-dec")).toBe(300000);
    expect(challanPaid(l, "c-nov")).toBe(100000);
    expect(challanBalance(l, "c-nov")).toBe(200000);
    expect(challanBalance(l, "c-dec")).toBe(300000);
  });

  it("status follows balance and due date", () => {
    const l = ledger();
    expect(challanStatus(l, NOV, "2026-12-22")).toBe("overdue");
    expect(challanStatus(l, DEC, "2026-12-22")).toBe("issued");
  });

  it("rejects non-integer paisa", () => {
    const l = ledger();
    l.items.push(line("bad", "c-dec", 10.5));
    expect(() => challanTotal(l, "c-dec")).toThrow(RangeError);
  });
});

describe("partial payment", () => {
  it("pays the oldest carried challan first, then the current one", () => {
    const l = ledger();
    expect(payableMinor(l, "c-dec")).toBe(500000);
    expect(allocate(l, "c-dec", 250000)).toEqual([
      { challan_id: "c-nov", amount_minor: 200000 },
      { challan_id: "c-dec", amount_minor: 50000 },
    ]);
    const after = apply(l, recordPayment(l, "c-dec", pay("p2", 250000)));
    expect(challanStatus(after, NOV, "2026-12-22")).toBe("paid");
    expect(challanStatus(after, DEC, "2026-12-22")).toBe("partial");
    expect(challanBalance(after, "c-dec")).toBe(250000);
    expect(payableMinor(after, "c-dec")).toBe(250000);
  });

  it("refuses zero, negative, fractional and over-payment", () => {
    const l = ledger();
    expect(() => allocate(l, "c-dec", 0)).toThrow();
    expect(() => allocate(l, "c-dec", -100)).toThrow();
    expect(() => allocate(l, "c-dec", 100.5)).toThrow();
    expect(() => allocate(l, "c-dec", 500001)).toThrow();
  });
});

describe("reversal", () => {
  it("adds a negative payment and allocations; history stays", () => {
    const l = ledger();
    const paid = apply(l, recordPayment(l, "c-dec", pay("p2", 500000)));
    expect(challanBalance(paid, "c-dec")).toBe(0);

    const rev = reversePayment(paid, "p2", { id: "p3", receipt_no: "R-p3", received_at: "2026-12-22T11:00:00+05:00", received_by: "admin", reason: "Wrong student" });
    expect(rev.payment.amount_minor).toBe(-500000);
    expect(rev.payment.reverses_payment_id).toBe("p2");
    const after = apply(paid, rev);
    expect(after.payments).toHaveLength(3); // nothing removed
    expect(challanBalance(after, "c-nov")).toBe(200000);
    expect(challanBalance(after, "c-dec")).toBe(300000);
  });

  it("cannot reverse twice, reverse a reversal, or skip the reason", () => {
    const l = ledger();
    const input = { id: "r1", receipt_no: "R-r1", received_at: "2026-12-22T11:00:00+05:00", received_by: "admin", reason: "Mistake" };
    const once = apply(l, reversePayment(l, "p1", input));
    expect(() => reversePayment(once, "p1", { ...input, id: "r2" })).toThrow(/already/);
    expect(() => reversePayment(once, "r1", { ...input, id: "r3" })).toThrow(/cannot/);
    expect(() => reversePayment(l, "p1", { ...input, reason: "  " })).toThrow(/reason/);
  });
});

describe("arrears line", () => {
  const student: Student = {
    id: "s1", admission_no: "1", family_id: "f1", first_name: "A", last_name: "B", dob: "2015-01-01",
    gender: "male", form_b_no: null, status: "active", admitted_on: "2020-04-01", section_id: "sec1",
  };
  let n = 0;
  const base = {
    students: [student],
    classIdOf: () => "cls1",
    structures: [{ class_id: "cls1", fee_head_id: "tuition", amount_minor: 300000 }],
    heads: [{ id: "tuition", name: "Tuition fee", frequency: "monthly" as const }],
    issue_date: "2027-01-01",
    due_date: "2027-01-10",
    newId: () => `new-${++n}`,
    nextChallanNo: () => "CH-2701-0001",
  };

  it("carries each unpaid earlier challan as a previous-balance line", () => {
    const { challans, items } = buildChallans(ledger(), { ...base, period: "2027-01" });
    expect(challans).toHaveLength(1);
    const carried = items.filter((i) => i.carried_from_challan_id);
    expect(carried.map((i) => [i.carried_from_challan_id, i.amount_minor])).toEqual([
      ["c-nov", 200000],
      ["c-dec", 300000],
    ]);
    const next: Ledger = { ...ledger(), challans: [...ledger().challans, ...challans], items: [...ledger().items, ...items] };
    expect(challanTotal(next, challans[0].id)).toBe(300000); // own lines only
    expect(payableMinor(next, challans[0].id)).toBe(800000);
  });

  it("skips students who already have a challan for the month", () => {
    expect(buildChallans(ledger(), { ...base, period: "2026-12" }).challans).toHaveLength(0);
  });
});

describe("dashboard figures", () => {
  it("month summary and defaulters", () => {
    const l = ledger();
    expect(monthSummary(l, "2026-12")).toEqual({ billed: 300000, collected: 0, outstanding: 500000 });
    expect(monthSummary(l, "2026-11").collected).toBe(100000);
    expect(defaulters(l, "2026-12-22")).toEqual([{ student_id: "s1", overdue_minor: 200000 }]);
  });
});
