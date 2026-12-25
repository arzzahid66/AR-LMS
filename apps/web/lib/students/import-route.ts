import "server-only";
import { unstable_rethrow } from "next/navigation";
import { callWithAuth } from "@/lib/auth/api";
import type { ApiClient } from "@fss/api-client";
import { errorDetail, scall, type SResult } from "@/lib/school/api";
import { CALL_MS, busyReason, type Busy } from "@/lib/students/import";

/** CSV download through our server, like the fee reports: on failure, back to the page that asked. */
export async function csvDownload(
  call: (client: ApiClient, init: { cache: "no-store"; parseAs: "stream"; signal: AbortSignal }) => Promise<{ data?: unknown; error?: unknown; response: Response }>,
  back: string,
): Promise<Response> {
  const failed = (why = "failed") => new Response(null, { status: 303, headers: { Location: `${back}?download=${why}` } });
  try {
    const init = { cache: "no-store" as const, parseAs: "stream" as const, signal: AbortSignal.timeout(CALL_MS) };
    const res = await callWithAuth((c) => call(c, init));
    const disposition = res.response.headers.get("content-disposition");
    if (!res.response.ok || !disposition) {
      // The request was streamed: a refusal's body is still the raw response.
      const error = await res.response.json().catch(() => res.error);
      return failed(busyReason(res.response.status, errorDetail(error)) ?? "failed");
    }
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

/** scall, but the queue's 429 / 503 is told apart from "no answer". */
export async function queued<T>(run: (client: ApiClient) => Promise<{ data?: T; error?: unknown; response: Response }>): Promise<SResult<T> | { kind: "busy"; why: Busy }> {
  let why: Busy | null = null;
  const result = await scall(async (client) => {
    const res = await run(client);
    why = busyReason(res.response.status, errorDetail(res.error));
    return res;
  });
  return why ? { kind: "busy", why } : result;
}
