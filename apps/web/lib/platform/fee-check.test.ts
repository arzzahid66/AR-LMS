import { describe, expect, it } from "vitest";
import { feeCheckStatus } from "@/lib/platform/fee-check";

const summary = (status: "never" | "ok" | "mismatch" | "failed", stale = false, mismatch_count = 0) => ({
  status, stale, mismatch_count, last_checked_at: null, challans_checked: 0, payments_checked: 0,
});

describe("feeCheckStatus", () => {
  it("is ok only for a recent clean check", () => {
    expect(feeCheckStatus(summary("ok")).state).toBe("ok");
    expect(feeCheckStatus(summary("ok", true)).state).toBe("stale");
    expect(feeCheckStatus(summary("never", true)).state).toBe("never");
    expect(feeCheckStatus(null).state).toBe("off");
  });
  it("keeps the problem count when the latest run failed", () => {
    expect(feeCheckStatus(summary("failed", false, 4))).toEqual({ state: "failed", problems: 4 });
    expect(feeCheckStatus(summary("mismatch", true, 2))).toEqual({ state: "mismatch", problems: 2 });
  });
});
