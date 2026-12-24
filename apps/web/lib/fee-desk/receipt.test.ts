import { describe, expect, it } from "vitest";
import { paidBefore } from "@/lib/fee-desk/receipt";

describe("paidBefore", () => {
  const history = [
    { payment_id: "a", amount_minor: 100000 },
    { payment_id: "b", amount_minor: 233335 },
    { payment_id: "c", amount_minor: -233335 },
  ];
  it("adds only the payments before this receipt, reversals included", () => {
    expect(paidBefore(history, "a")).toBe(0);
    expect(paidBefore(history, "b")).toBe(100000);
    expect(paidBefore(history, "c")).toBe(333335);
  });
  it("says nothing was paid before when the receipt is not listed", () => {
    expect(paidBefore(history, "x")).toBe(0);
  });
});
