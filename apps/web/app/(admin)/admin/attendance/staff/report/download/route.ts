import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { callWithAuth } from "@/lib/auth/api";
import { isoMonth } from "@/lib/roll-call/sheet";
import { UUID_RE } from "@/lib/school/api";
import { isApiMode } from "@/lib/tenant";

// The staff month as CSV (API mode). As with the fee reports: our server adds the token from the httpOnly
// cookie and streams the file through. The API checks the module, `staff.view` and the branch.
export async function GET(request: NextRequest) {
  const branch_id = request.nextUrl.searchParams.get("branch_id") ?? "";
  const month = isoMonth(request.nextUrl.searchParams.get("month") ?? undefined);
  if (!isApiMode() || !UUID_RE.test(branch_id)) return new Response(null, { status: 404 });
  const only_absent_late = request.nextUrl.searchParams.get("only_absent_late") === "true" || undefined;
  const back = () => {
    const query = new URLSearchParams({ branch_id, ...(month ? { month } : {}), ...(only_absent_late ? { only_absent_late: "true" } : {}), download: "failed" });
    return new Response(null, { status: 303, headers: { Location: `/admin/attendance/staff/report?${query}` } });
  };
  try {
    const res = await callWithAuth((c) =>
      c.GET("/api/v1/attendance/staff/report.csv", {
        cache: "no-store",
        parseAs: "stream",
        signal: AbortSignal.timeout(60_000),
        params: { query: { branch_id, month, only_absent_late } },
      }),
    );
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
