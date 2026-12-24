// The notice and the findings page with mocked API answers (mismatches are never planted in a database).
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeeCheck } from "@/lib/fee-desk/check";
import type { SResult } from "@/lib/school/api";
import { FeeCheckNotice } from "@/components/fee-desk/check";
import { ApiFeeCheckPage } from "@/components/fee-desk/check-page";

const answer = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/school/api", () => ({ scall: async () => answer.value, signal: () => undefined }));
vi.mock("@/lib/school/access", () => ({ settingsUser: async () => ({}) }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect ${path}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));

const AT = "2026-12-24T21:00:00Z";
const run = (status: "ok" | "mismatch" | "failed", mismatch_count = 0) => ({
  id: "r", status, mismatch_count, started_at: AT, finished_at: AT, challans_checked: 60, payments_checked: 45,
});
const finding = (over: Partial<FeeCheck["findings"][number]>) => ({
  kind: "challan_total" as const, challan_id: null, challan_no: null, payment_id: null, receipt_no: null, expected: 0, found: 0, ...over,
});
function given(over: Partial<FeeCheck>) {
  const data = { latest: run("ok"), last_completed: run("ok"), stale: false, findings: [], total: 0, truncated: false, page: 1, page_size: 50, ...over } satisfies FeeCheck;
  answer.value = { kind: "ok", data } satisfies SResult<FeeCheck>;
}
const html = async (node: Promise<ReactNode>) => renderToStaticMarkup((await node) as never).replaceAll("\u00a0", " ");
const notice = () => html(FeeCheckNotice({ line: true }));

beforeEach(() => given({}));

describe("fee check notice", () => {
  it("has no banner when the check is clean", async () => {
    const out = await notice();
    expect(out).toContain("all fee records add up");
    expect(out).not.toContain("fee-check-banner");
  });
  it("tells what is wrong, that nothing was changed and what to do", async () => {
    given({ latest: run("mismatch", 2), last_completed: run("mismatch", 2) });
    const out = await notice();
    for (const text of ["Some fee records do not add up", "Problems: 2.", "Nothing was changed automatically.", "What to do:", 'href="/admin/fees/check"']) expect(out).toContain(text);
  });
  it("never says the records add up for failed, stale or never checked", async () => {
    for (const over of [{ latest: run("failed") }, { stale: true }, { latest: null, last_completed: null, stale: true }]) {
      given(over);
      const out = await notice();
      expect(out).not.toContain("add up.");
      expect(out).toContain("fee-check-banner");
      expect(out).not.toContain("fee-check-line"); // the banner says it; no second line
      expect(out).toContain('href="/admin/fees/check"');
    }
    given({ latest: run("failed") }); // the last finished check is clean and recent
    const out = await notice();
    expect(out).toContain("The last fee check failed");
    expect(out).toContain("fee-check-banner");
  });
  it("shows nothing for 403, and only a small note when the API is down", async () => {
    answer.value = { kind: "forbidden", detail: "permission denied" };
    expect(await notice()).toBe("");
    answer.value = { kind: "unavailable" };
    const out = await notice();
    expect(out).toContain("could not be loaded");
    expect(out).not.toContain("fee-check-banner");
  });
});

describe("findings page", () => {
  it("links each row to its challan or receipt, amounts in rupees and counts as counts", async () => {
    const bad = run("mismatch", 3);
    given({
      latest: bad,
      last_completed: bad,
      total: 3,
      findings: [
        finding({ challan_id: "c1", challan_no: "CH-1", expected: 125000, found: 130050 }),
        finding({ kind: "discount_line", challan_id: "c2", challan_no: "CH-2", expected: -10000, found: -20000 }),
        finding({ kind: "reversed_twice", payment_id: "p1", receipt_no: "R-9", expected: 1, found: 2 }),
      ],
    });
    const out = await html(ApiFeeCheckPage({ page: 1 }));
    for (const text of [
      "add up to Rs 1,250, but its total says Rs 1,300.50",
      "discount on this challan is Rs 200. The approved discount gives Rs 100.",
      "reversed 2 times",
      'href="/admin/fees/challans/c1"',
      'href="/admin/fees/receipts/p1"',
      "Open receipt R-9",
    ])
      expect(out).toContain(text);
  });
  it("shows an unknown kind without a link, and says when the list is cut short", async () => {
    const bad = run("mismatch", 1200);
    const unknown = finding({ kind: "something_new" as never, expected: 5, found: 9 });
    given({ latest: bad, last_completed: bad, total: 1, truncated: true, findings: [unknown] });
    const out = await html(ApiFeeCheckPage({ page: 1 }));
    expect(out).toContain("A record does not match");
    expect(out).toContain("Showing the first 1 of 1200.");
    expect(out).not.toContain("/admin/fees/challans/");
    expect(out).not.toContain("/admin/fees/receipts/");
  });
  it("words the school-wide findings as counts, with no link", async () => {
    const bad = run("mismatch", 2);
    const kind = (k: string, expected: number, found: number) => finding({ kind: k as never, expected, found });
    given({ latest: bad, last_completed: bad, total: 2, findings: [kind("receipt_count", 4, 3), kind("orphan_line", 0, 150000)] });
    const out = await html(ApiFeeCheckPage({ page: 1 }));
    expect(out).toContain("Receipt numbers issued: 4. Payments on record: 3.");
    expect(out).toContain("A line of Rs 1,500 belongs to a challan");
    expect(out).not.toContain("Showing the first");
    expect(out).not.toContain("/admin/fees/challans/");
  });
  it("does not say 'no problems' for an old or failed check", async () => {
    given({ latest: run("failed") });
    expect(await html(ApiFeeCheckPage({ page: 1 }))).toContain("does not cover the time since then");
    given({});
    expect(await html(ApiFeeCheckPage({ page: 1 }))).toContain("No problems found. Challans checked: 60.");
  });
  it("sends a user without the permission back to the fees page", async () => {
    answer.value = { kind: "forbidden", detail: "" };
    await expect(ApiFeeCheckPage({ page: 1 })).rejects.toThrow("redirect /admin/fees");
  });
});
