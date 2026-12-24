import { describe, expect, it } from "vitest";
import { feeCheckView, isKnownKind, type FeeCheck } from "@/lib/fee-desk/check";

const AT = "2026-12-24T21:00:00Z";
const run = (status: "ok" | "mismatch" | "failed", mismatch_count = 0) => ({
  id: "r", status, mismatch_count, started_at: AT, finished_at: AT, challans_checked: 1, payments_checked: 1,
});
const view = (over: Partial<FeeCheck>) =>
  feeCheckView({ kind: "ok", data: { latest: run("ok"), last_completed: run("ok"), stale: false, findings: [], total: 0, truncated: false, page: 1, page_size: 50, ...over } });

describe("feeCheckView", () => {
  it("is ok, with no banner, only for a recent clean check", () => {
    expect(view({})).toEqual({ kind: "checked", state: "ok", banner: null, checkedAt: AT, count: 0 });
  });
  it("shows a banner for a mismatch, also when it is old", () => {
    const bad = run("mismatch", 3);
    expect(view({ latest: bad, last_completed: bad })).toMatchObject({ state: "mismatch", banner: "mismatch", count: 3 });
    expect(view({ latest: bad, last_completed: bad, stale: true })).toMatchObject({ state: "mismatch", banner: "mismatch" });
  });
  it("says the latest run failed, keeping the last finished result", () => {
    expect(view({ latest: run("failed") })).toMatchObject({ state: "failed", banner: "failed", checkedAt: AT });
    expect(view({ latest: run("failed"), last_completed: run("mismatch", 2) })).toMatchObject({ state: "failed", banner: "mismatch", count: 2 });
    expect(view({ latest: run("failed"), last_completed: null, stale: true })).toMatchObject({ state: "failed", banner: "failed", checkedAt: null });
  });
  it("is never ok when stale or never checked", () => {
    expect(view({ stale: true })).toMatchObject({ state: "stale", banner: "stale" });
    expect(view({ latest: null, last_completed: null, stale: true })).toMatchObject({ state: "never", banner: "stale", checkedAt: null });
  });
  it("shows nothing for 403 (or no such school), and 'unreadable' when the API is down", () => {
    expect(feeCheckView({ kind: "forbidden", detail: "" })).toEqual({ kind: "hidden" });
    expect(feeCheckView({ kind: "not_found" })).toEqual({ kind: "hidden" });
    expect(feeCheckView({ kind: "unavailable" })).toEqual({ kind: "unreadable" });
    expect(feeCheckView({ kind: "invalid", detail: "x" })).toEqual({ kind: "unreadable" });
  });
});

describe("finding kinds", () => {
  it("does not trust a kind it has no words for", () => {
    expect(isKnownKind("over_paid")).toBe(true);
    expect(isKnownKind("receipt_count")).toBe(true);
    expect(isKnownKind("something_new")).toBe(false);
  });
});
