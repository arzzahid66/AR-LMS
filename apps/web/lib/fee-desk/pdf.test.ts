import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/(admin)/admin/fees/pdf/[kind]/route";
import { pdfErrorKey, pdfHref, pdfStatus, readPdfTarget, safePdfName } from "@/lib/fee-desk/pdf";

const state = vi.hoisted(() => ({
  calls: [] as { path: string; params: unknown }[],
  answer: () => new Response("%PDF-1.7", { headers: { "content-disposition": 'attachment; filename="challan-CH-1.pdf"' } }),
}));
vi.mock("@/lib/auth/api", () => ({
  callWithAuth: async (run: (client: unknown) => Promise<{ response: Response }>) =>
    run({
      GET: async (path: string, init: { params: unknown }) => {
        state.calls.push({ path, params: init.params });
        return { response: state.answer() };
      },
    }),
}));
vi.mock("@/lib/tenant", () => ({ isApiMode: () => true }));

const ID = "01a2a722-cc38-76a3-8aa5-7ad6e0bdafc0";
const ask = (url: string, headers?: Record<string, string>) => {
  const request = new NextRequest(`http://localhost${url}`, { headers });
  return GET(request, { params: Promise.resolve({ kind: request.nextUrl.pathname.split("/").at(-1)! }) });
};

beforeEach(() => {
  state.calls = [];
  state.answer = () => new Response("%PDF-1.7", { headers: { "content-disposition": 'attachment; filename="challan-CH-1.pdf"' } });
});

describe("pdf values", () => {
  it("accepts only whole ids and real months, and builds its own links", () => {
    const target = { kind: "class", class_id: ID, period: "2026-12" } as const;
    expect(readPdfTarget("class", new URL(`http://x${pdfHref(target)}`).searchParams)).toEqual(target);
    for (const [kind, q] of [
      ["challan", "id=../../auth/me"],
      ["other", `id=${ID}`],
      ["class", `class_id=${ID}&period=2026-13`],
      ["class", `class_id=${ID}&period=2026-12&section_id=all`],
      ["class", "period=2026-12"],
    ] as const)
      expect(readPdfTarget(kind, new URLSearchParams(q)), q).toBeNull();
  });
  it("keeps only a plain file name", () => {
    expect(safePdfName('attachment; filename="challans-2026-12-Grade-1.pdf"')).toBe("challans-2026-12-Grade-1.pdf");
    for (const bad of [null, 'attachment; filename="../x.pdf"', 'attachment; filename="a.html"']) expect(safePdfName(bad)).toBe("fees.pdf");
  });
  it("explains each refusal", () => {
    expect(pdfStatus(500)).toBe(502);
    expect(pdfErrorKey(404, "class")).toBe("pdf.err.none");
    expect(pdfErrorKey(422, "class")).toBe("pdf.err.tooMany");
    expect(pdfErrorKey(422, "family")).toBe("pdf.err.family");
    expect(pdfErrorKey(429, "class")).toBe("pdf.err.busy");
    expect(pdfErrorKey(503, "challan")).toBe("pdf.err.busy");
  });
});

describe("pdf route", () => {
  it("asks the API for the fixed target and sends the file with safe headers", async () => {
    const res = await ask(`/admin/fees/pdf/class?class_id=${ID}&period=2026-12&extra=1`);
    expect(state.calls).toEqual([{ path: "/api/v1/fees/challans/pdf", params: { query: { class_id: ID, period: "2026-12", section_id: undefined } } }]);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="challan-CH-1.pdf"');
    expect(await res.text()).toBe("%PDF-1.7");
  });
  it("passes a refusal on as a bare status", async () => {
    state.answer = () => new Response('{"detail":"secret"}', { status: 503 });
    const res = await ask(`/admin/fees/pdf/challan?id=${ID}`);
    expect([res.status, await res.text(), res.headers.get("cache-control")]).toEqual([503, "", "no-store"]);
  });
  it("reports a time-out", async () => {
    state.answer = () => {
      throw new DOMException("slow", "TimeoutError");
    };
    expect((await ask(`/admin/fees/pdf/family?id=${ID}`)).status).toBe(504);
  });
  it("never calls the API for bad values or another website", async () => {
    expect((await ask("/admin/fees/pdf/challan?id=1")).status).toBe(404);
    expect((await ask(`/admin/fees/pdf/challan?id=${ID}`, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await ask(`/admin/fees/pdf/challan?id=${ID}`, { "sec-fetch-site": "same-site" })).status).toBe(403);
    expect(state.calls).toEqual([]);
  });
});
