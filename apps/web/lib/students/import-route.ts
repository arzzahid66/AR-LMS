import "server-only";
import { unstable_rethrow } from "next/navigation";
import { callWithAuth } from "@/lib/auth/api";
import type { ApiClient } from "@fss/api-client";

/** CSV download through our server, like the fee reports: on failure, back to the page that asked. */
export async function csvDownload(
  call: (client: ApiClient, init: { cache: "no-store"; parseAs: "stream"; signal: AbortSignal }) => Promise<{ data?: unknown; error?: unknown; response: Response }>,
  back: string,
): Promise<Response> {
  const failed = () => new Response(null, { status: 303, headers: { Location: `${back}?download=failed` } });
  try {
    const init = { cache: "no-store" as const, parseAs: "stream" as const, signal: AbortSignal.timeout(60_000) };
    const res = await callWithAuth((c) => call(c, init));
    const disposition = res.response.headers.get("content-disposition");
    if (!res.response.ok || !disposition) return failed();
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
    return failed();
  }
}
