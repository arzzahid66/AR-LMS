import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { callWithAuth } from "@/lib/auth/api";
import { pdfStatus, readPdfTarget, safePdfName } from "@/lib/fee-desk/pdf";
import { isApiMode } from "@/lib/tenant";

// Fee PDFs (API mode). The browser asks our server with its httpOnly cookies; we add the token and pass
// the file through. The API checks the module, `fees.view` and the branch scope. Failures are a bare
// status, which the button turns into a sentence.
const NO_STORE = { "Cache-Control": "no-store" };
const refuse = (status: number) => new Response(null, { status, headers: NO_STORE });

export async function GET(request: NextRequest, { params }: { params: Promise<{ kind: string }> }) {
  if (!isApiMode()) return refuse(404);
  // Making a PDF is slow work: another website must not be able to start it in the user's name.
  // Not even another school's subdomain ("same-site"). Old browsers send no header.
  if (!["same-origin", "none", null].includes(request.headers.get("sec-fetch-site"))) return refuse(403);
  const { kind } = await params;
  const target = readPdfTarget(kind, request.nextUrl.searchParams);
  if (!target) return refuse(404);

  // A whole class takes a while; the limit covers the whole download.
  const init = { cache: "no-store" as const, parseAs: "stream" as const, signal: AbortSignal.timeout(120_000) };
  try {
    const { response } = await callWithAuth((c) =>
      target.kind === "challan"
        ? c.GET("/api/v1/fees/challans/{challan_id}/pdf", { ...init, params: { path: { challan_id: target.challan_id } } })
        : target.kind === "family"
          ? c.GET("/api/v1/fees/students/{student_id}/family-slip/pdf", { ...init, params: { path: { student_id: target.student_id } } })
          : c.GET("/api/v1/fees/challans/pdf", {
              ...init,
              params: { query: { class_id: target.class_id, period: target.period, section_id: target.section_id } },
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
