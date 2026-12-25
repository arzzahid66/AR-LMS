import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { callWithAuth } from "@/lib/auth/api";
import { UUID_RE, errorDetail } from "@/lib/school/api";
import { MAX_FILE_BYTES } from "@/lib/students/import";
import { isApiMode } from "@/lib/tenant";

// The CSV upload (API mode): the browser sends the file's bytes with its httpOnly cookies, we add the token
// and pass them on unchanged. A route handler, not a server action (those stop at 1 MB). The API checks the
// module, `students.manage` in the branch and the file itself.
const NO_STORE = { "Cache-Control": "no-store" };
const refuse = (status: number, detail = "") => Response.json({ detail }, { status, headers: NO_STORE });

/** It changes data, so another website (even another school's subdomain) must not be able to send it. */
function sameOrigin(request: NextRequest): boolean {
  if (!["same-origin", "none", null].includes(request.headers.get("sec-fetch-site"))) return false;
  const origin = request.headers.get("origin");
  if (origin && URL.parse(origin)?.host !== request.headers.get("host")) return false;
  // A form on another site cannot send this type without asking first.
  return request.headers.get("content-type") === "text/csv";
}

/** The body, or null as soon as it passes the limit. */
async function readFile(request: NextRequest): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_FILE_BYTES) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_FILE_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function POST(request: NextRequest) {
  if (!isApiMode()) return refuse(404);
  if (!sameOrigin(request)) return refuse(403);
  const branch_id = request.nextUrl.searchParams.get("branch_id") ?? "";
  const session_id = request.nextUrl.searchParams.get("session_id") ?? "";
  if (!UUID_RE.test(branch_id) || !UUID_RE.test(session_id)) return refuse(404);
  try {
    const file = await readFile(request);
    if (!file) return refuse(413);
    const signal = AbortSignal.timeout(60_000);
    const { data, error, response } = await callWithAuth((c) =>
      c.POST("/api/v1/students/imports", {
        params: { query: { branch_id, session_id } },
        // Raw bytes, not JSON: the generated type only knows "a binary string".
        body: file as unknown as string,
        bodySerializer: (bytes) => bytes,
        headers: { "Content-Type": "text/csv" },
        signal,
      }),
    );
    if (!data) return refuse(response.status, errorDetail(error));
    return Response.json({ id: data.id }, { status: 201, headers: NO_STORE });
  } catch (error) {
    unstable_rethrow(error); // redirect to login
    return refuse(502);
  }
}
