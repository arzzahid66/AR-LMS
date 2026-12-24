import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { callWithAuth } from "@/lib/auth/api";
import { query, readMonth, readRange, reportPath, REPORTS } from "@/lib/fee-desk/report";
import { UUID_RE } from "@/lib/school/api";
import { isApiMode } from "@/lib/tenant";

// CSV downloads (API mode). The browser asks our server with its httpOnly cookies; we add the token and
// stream the file through, so the token never reaches the page and a large file is not held or cut.
// The API checks the module, `fees.view` and the branch scope. Failures go back to the report page.
export async function GET(request: NextRequest, { params }: { params: Promise<{ report: string }> }) {
  const { report: name } = await params;
  const report = REPORTS.find((r) => r === name);
  if (!isApiMode() || !report) return new Response(null, { status: 404 });
  const q = (name: string) => request.nextUrl.searchParams.get(name) ?? undefined;
  const id = (name: string) => (UUID_RE.test(q(name) ?? "") ? q(name) : undefined);
  const back = () => {
    const filters = Object.fromEntries(request.nextUrl.searchParams);
    return new Response(null, { status: 303, headers: { Location: `${reportPath(report)}?${query({ ...filters, download: "failed" })}` } });
  };

  // Streaming: the time limit covers the whole download, so it is generous.
  const init = { cache: "no-store" as const, parseAs: "stream" as const, signal: AbortSignal.timeout(120_000) };
  try {
    let res;
    if (report === "collection") {
      const range = readRange(q("from"), q("to"), "");
      if (!range.ok) return back();
      res = await callWithAuth((c) => c.GET("/api/v1/fees/reports/collection.csv", { ...init, params: { query: { from: range.from, to: range.to } } }));
    } else if (report === "month") {
      const period = readMonth(q("period"), "");
      if (!period) return back();
      res = await callWithAuth((c) => c.GET("/api/v1/fees/reports/month.csv", { ...init, params: { query: { period } } }));
    } else {
      const class_id = id("class_id");
      if (!class_id) return back();
      res = await callWithAuth((c) => c.GET("/api/v1/fees/reports/fee-list.csv", { ...init, params: { query: { class_id, session_id: id("session_id") } } }));
    }
    const disposition = res.response.headers.get("content-disposition");
    if (!res.response.ok || !disposition) return back();
    return new Response(res.response.body, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": disposition,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    unstable_rethrow(error); // redirect to login
    return back();
  }
}
