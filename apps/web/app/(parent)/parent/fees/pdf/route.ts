import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { callWithAuth } from "@/lib/auth/api";
import { pdfStatus, safePdfName } from "@/lib/fee-desk/pdf";
import { isUuid } from "@/lib/parent/views";
import { isApiMode } from "@/lib/tenant";

// A parent's challan PDF (API mode), passed through our server like the office one. The API decides
// whose challan it is; failures are a bare status, which the button turns into a sentence.
const NO_STORE = { "Cache-Control": "no-store" };
const refuse = (status: number) => new Response(null, { status, headers: NO_STORE });

export async function GET(request: NextRequest) {
  if (!isApiMode()) return refuse(404);
  // Making a PDF is slow work: another website must not be able to start it in the user's name.
  if (!["same-origin", "none", null].includes(request.headers.get("sec-fetch-site"))) return refuse(403);
  const student_id = request.nextUrl.searchParams.get("child") ?? "";
  const challan_id = request.nextUrl.searchParams.get("challan") ?? "";
  if (!isUuid(student_id) || !isUuid(challan_id)) return refuse(404);

  try {
    const { response } = await callWithAuth((c) =>
      c.GET("/api/v1/parent/children/{student_id}/challans/{challan_id}/pdf", {
        cache: "no-store",
        parseAs: "stream",
        signal: AbortSignal.timeout(120_000),
        params: { path: { student_id, challan_id } },
      }),
    );
    if (!response.ok) return refuse(pdfStatus(response.status));
    return new Response(response.body, {
      headers: {
        ...NO_STORE,
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${safePdfName(response.headers.get("content-disposition"))}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    unstable_rethrow(error); // redirect to login
    return refuse(error instanceof Error && error.name === "TimeoutError" ? 504 : 502);
  }
}
