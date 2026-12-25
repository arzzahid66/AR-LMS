import "server-only";
import { unstable_rethrow } from "next/navigation";
import type { ApiClient, components } from "@fss/api-client";
import { callWithAuth, signal } from "@/lib/auth/api";
import { isImportRunning } from "@/lib/school/write";

// Server-side calls for the school admin screens (API mode). Tokens stay in httpOnly cookies; a 401 is
// refreshed once by callWithAuth, otherwise the browser is sent to login.

type S = components["schemas"];
export type SchoolUser = S["User"];
export type SchoolRole = S["Role"];
export type SchoolBranch = S["Branch"];
export type SchoolSession = S["AcademicSession"];

export type SResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "forbidden"; detail: string }
  | { kind: "not_found" }
  | { kind: "invalid"; detail: string } // 400 / 409 / 422: the API's message
  | { kind: "unavailable"; importing?: boolean }; // importing: a write refused by a running student import

type Raw<T> = { data?: T; error?: unknown; response: Response };

export { signal };

/** One authenticated call. Network errors and 5xx become "unavailable"; never throws except for redirects. */
export async function scall<T>(run: (client: ApiClient) => Promise<Raw<T>>): Promise<SResult<T>> {
  let res: Raw<T>;
  try {
    res = await callWithAuth(run);
  } catch (error) {
    unstable_rethrow(error); // redirect to login
    return { kind: "unavailable" };
  }
  const status = res.response.status;
  if (res.response.ok) return { kind: "ok", data: res.data as T }; // 204 has no body
  if (status === 403) return { kind: "forbidden", detail: errorDetail(res.error) };
  if (status === 404) return { kind: "not_found" };
  if (status === 400 || status === 409 || status === 422) return { kind: "invalid", detail: errorDetail(res.error) };
  return { kind: "unavailable", importing: isImportRunning(status, errorDetail(res.error)) };
}

/** First readable message from an API error body ({detail: string} or a FastAPI validation list). */
export function errorDetail(error: unknown): string {
  const detail = (error as { detail?: unknown } | undefined)?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail) && detail.length > 0) {
    const first = detail[0] as { msg?: unknown; loc?: unknown[] };
    const where = Array.isArray(first.loc) ? String(first.loc[first.loc.length - 1] ?? "") : "";
    return `${where ? `${where}: ` : ""}${typeof first.msg === "string" ? first.msg : ""}`.trim();
  }
  return "";
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
