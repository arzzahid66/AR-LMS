// Fee math for the prototype (RULES R4). Pure functions over one school's ledger.
// - A challan's paid amount and balance are always computed from payment allocations.
// - Nothing is edited or deleted: payments and reversals only add rows.
// - "Previous balance" lines point at the original unpaid challan; paying them allocates to that challan.
// Planned: the same rules live in the API (fees service + DB triggers); the UI only shows results.

import type {
  FeeChallan,
  FeeChallanItem,
  FeeHead,
  FeeStructure,
  Ledger,
  Payment,
  PaymentAllocation,
  PaymentMethod,
  Student,
} from "@/mocks/school-types";

export type FeeStatus = "issued" | "partial" | "paid" | "overdue";

function assertPaisa(n: number): void {
  if (!Number.isSafeInteger(n)) throw new RangeError("amount must be a whole number of paisa");
}

function sum(values: number[]): number {
  return values.reduce((acc, v) => {
    assertPaisa(v);
    return acc + v;
  }, 0);
}

/** Own lines only (previous-balance lines belong to the original challan). */
export function challanTotal(ledger: Ledger, challanId: string): number {
  return sum(ledger.items.filter((i) => i.challan_id === challanId && !i.carried_from_challan_id).map((i) => i.amount_minor));
}

export function challanPaid(ledger: Ledger, challanId: string): number {
  return sum(ledger.allocations.filter((a) => a.challan_id === challanId).map((a) => a.amount_minor));
}

export function challanBalance(ledger: Ledger, challanId: string): number {
  return challanTotal(ledger, challanId) - challanPaid(ledger, challanId);
}

export function challanStatus(ledger: Ledger, challan: FeeChallan, today: string): FeeStatus {
  const balance = challanBalance(ledger, challan.id);
  if (balance <= 0) return "paid";
  if (today > challan.due_date) return "overdue";
  return challanPaid(ledger, challan.id) > 0 ? "partial" : "issued";
}

/** Earlier challans carried on this one, with their balance now (oldest first). */
export function carriedChallans(ledger: Ledger, challanId: string): { challan: FeeChallan; balance: number }[] {
  const ids = ledger.items.filter((i) => i.challan_id === challanId && i.carried_from_challan_id).map((i) => i.carried_from_challan_id!);
  return ledger.challans
    .filter((c) => ids.includes(c.id))
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((challan) => ({ challan, balance: challanBalance(ledger, challan.id) }));
}

/** What the payer owes at the counter for this challan: its balance + unpaid carried challans. */
export function payableMinor(ledger: Ledger, challanId: string): number {
  const arrears = carriedChallans(ledger, challanId).map((c) => Math.max(c.balance, 0));
  return Math.max(challanBalance(ledger, challanId), 0) + sum(arrears);
}

/** Split a payment: oldest carried challans first, then this challan. */
export function allocate(ledger: Ledger, challanId: string, amountMinor: number): { challan_id: string; amount_minor: number }[] {
  assertPaisa(amountMinor);
  if (amountMinor <= 0) throw new RangeError("amount must be more than zero");
  if (amountMinor > payableMinor(ledger, challanId)) throw new RangeError("amount is more than the amount due");
  const targets = [
    ...carriedChallans(ledger, challanId).map((c) => ({ id: c.challan.id, due: c.balance })),
    { id: challanId, due: challanBalance(ledger, challanId) },
  ];
  const result: { challan_id: string; amount_minor: number }[] = [];
  let left = amountMinor;
  for (const t of targets) {
    if (left === 0) break;
    const part = Math.min(left, Math.max(t.due, 0));
    if (part > 0) {
      result.push({ challan_id: t.id, amount_minor: part });
      left -= part;
    }
  }
  return result;
}

export type NewPayment = {
  id: string;
  receipt_no: string;
  method: PaymentMethod;
  amount_minor: number;
  received_at: string;
  received_by: string;
  reference: string | null;
};

/** A counter payment for a challan. Returns rows to append; the ledger itself is not changed. */
export function recordPayment(ledger: Ledger, challanId: string, input: NewPayment): { payment: Payment; allocations: PaymentAllocation[] } {
  const parts = allocate(ledger, challanId, input.amount_minor);
  return {
    payment: { ...input, reverses_payment_id: null, reason: null },
    allocations: parts.map((p) => ({ payment_id: input.id, ...p })),
  };
}

export function reversalOf(ledger: Ledger, paymentId: string): Payment | undefined {
  return ledger.payments.find((p) => p.reverses_payment_id === paymentId);
}

/** Correct a payment by adding a reversing payment with negative allocations (never edit or delete). */
export function reversePayment(
  ledger: Ledger,
  paymentId: string,
  input: { id: string; receipt_no: string; received_at: string; received_by: string; reason: string },
): { payment: Payment; allocations: PaymentAllocation[] } {
  const original = ledger.payments.find((p) => p.id === paymentId);
  if (!original) throw new Error("payment not found");
  if (original.reverses_payment_id) throw new Error("a reversal cannot be reversed");
  if (reversalOf(ledger, paymentId)) throw new Error("payment is already reversed");
  if (!input.reason.trim()) throw new Error("a reason is required");
  return {
    payment: {
      id: input.id,
      receipt_no: input.receipt_no,
      method: original.method,
      amount_minor: -original.amount_minor,
      received_at: input.received_at,
      received_by: input.received_by,
      reference: original.receipt_no,
      reverses_payment_id: original.id,
      reason: input.reason.trim(),
    },
    allocations: ledger.allocations
      .filter((a) => a.payment_id === paymentId)
      .map((a) => ({ payment_id: input.id, challan_id: a.challan_id, amount_minor: -a.amount_minor })),
  };
}

export function challanStudentId(ledger: Ledger, challanId: string): string | undefined {
  return ledger.items.find((i) => i.challan_id === challanId)?.student_id;
}

/**
 * New challans for a month: one per student with the class's fee heads, plus a previous-balance line
 * for each earlier challan of that student that still has a balance. Students who already have a
 * challan for the month are skipped.
 */
export function buildChallans(
  ledger: Ledger,
  input: {
    students: Student[];
    classIdOf: (student: Student) => string;
    structures: FeeStructure[];
    heads: FeeHead[];
    period: string;
    issue_date: string;
    due_date: string;
    newId: () => string;
    nextChallanNo: () => string;
  },
): { challans: FeeChallan[]; items: FeeChallanItem[] } {
  const challans: FeeChallan[] = [];
  const items: FeeChallanItem[] = [];
  for (const student of input.students) {
    const own = ledger.challans.filter((c) => challanStudentId(ledger, c.id) === student.id);
    if (own.some((c) => c.period === input.period)) continue;
    const challan: FeeChallan = {
      id: input.newId(),
      challan_no: input.nextChallanNo(),
      family_id: null,
      period: input.period,
      issue_date: input.issue_date,
      due_date: input.due_date,
    };
    challans.push(challan);
    for (const s of input.structures.filter((fs) => fs.class_id === input.classIdOf(student))) {
      const head = input.heads.find((h) => h.id === s.fee_head_id);
      items.push({
        id: input.newId(),
        challan_id: challan.id,
        student_id: student.id,
        fee_head_id: s.fee_head_id,
        description: head?.name ?? s.fee_head_id,
        amount_minor: s.amount_minor,
        carried_from_challan_id: null,
      });
    }
    for (const earlier of own.filter((c) => c.period < input.period).sort((a, b) => a.period.localeCompare(b.period))) {
      const balance = challanBalance(ledger, earlier.id);
      if (balance <= 0) continue;
      items.push({
        id: input.newId(),
        challan_id: challan.id,
        student_id: student.id,
        fee_head_id: null,
        description: `Previous balance (${earlier.challan_no})`,
        amount_minor: balance,
        carried_from_challan_id: earlier.id,
      });
    }
  }
  return { challans, items };
}

/** Dashboard figures for a month. Collected = allocations of payments received in that month (reversals count negative). */
export function monthSummary(ledger: Ledger, period: string) {
  const billed = sum(ledger.challans.filter((c) => c.period === period).map((c) => challanTotal(ledger, c.id)));
  const paymentIds = new Set(ledger.payments.filter((p) => p.received_at.startsWith(period)).map((p) => p.id));
  const collected = sum(ledger.allocations.filter((a) => paymentIds.has(a.payment_id)).map((a) => a.amount_minor));
  const outstanding = sum(ledger.challans.map((c) => Math.max(challanBalance(ledger, c.id), 0)));
  return { billed, collected, outstanding };
}

/** Students with overdue balance, largest first. */
export function defaulters(ledger: Ledger, today: string): { student_id: string; overdue_minor: number }[] {
  const byStudent = new Map<string, number>();
  for (const c of ledger.challans) {
    if (challanStatus(ledger, c, today) !== "overdue") continue;
    const sid = challanStudentId(ledger, c.id);
    if (!sid) continue;
    byStudent.set(sid, (byStudent.get(sid) ?? 0) + challanBalance(ledger, c.id));
  }
  return [...byStudent.entries()]
    .map(([student_id, overdue_minor]) => ({ student_id, overdue_minor }))
    .sort((a, b) => b.overdue_minor - a.overdue_minor);
}
