import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { callWithAuth } from "@/lib/auth/api";
import { ACCESS_COOKIE, REFRESH_COOKIE } from "@/lib/auth/cookies";
import { UUID_RE, errorDetail } from "@/lib/school/api";
import { CALL_MS, MAX_FILE_BYTES, READ_MS, readLimited } from "@/lib/students/import";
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

export async function POST(request: NextRequest) {
  if (!isApiMode()) return refuse(404);
  if (!sameOrigin(request)) return refuse(403);
  // Signed out: don't read a body at all. The API checks the token itself.
  if (!request.cookies.has(ACCESS_COOKIE) && !request.cookies.has(REFRESH_COOKIE)) return refuse(401);
  const branch_id = request.nextUrl.searchParams.get("branch_id") ?? "";
  const session_id = request.nextUrl.searchParams.get("session_id") ?? "";
  if (!UUID_RE.test(branch_id) || !UUID_RE.test(session_id)) return refuse(404);
  try {
    const file = await readLimited(request.body, MAX_FILE_BYTES, READ_MS);
    if (file === "tooLarge") return refuse(413);
    if (file === "slow") return refuse(408);
    const signal = AbortSignal.timeout(CALL_MS);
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
