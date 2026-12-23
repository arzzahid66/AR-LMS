import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { createPlatformClient, type PlatformClient, type platformComponents } from "@fss/api-client";
import { cookieSecure } from "@/lib/auth/cookies";
import { PLATFORM_ACCESS_COOKIE, PLATFORM_CHALLENGE_COOKIE, accessCookie, challengeCookie, clearedPlatformCookies } from "@/lib/platform/cookies";

// Server-side Super Admin API calls (`PLATFORM_API_URL`, never exposed to browser JS). The token lives only in
// an httpOnly cookie (lib/platform/cookies.ts). No refresh token: after 30 minutes the admin signs in again.

type Schemas = platformComponents["schemas"];
export type AdminMe = Schemas["AdminMe"];
export type SchoolSummary = Schemas["SchoolSummary"];
export type SchoolDetail = Schemas["SchoolDetail"];
export type PlatformPlan = Schemas["Plan"];
export type PlatformFlag = Schemas["Flag"];
export type AuditEntry = Schemas["AuditEntry"];

export const TIMEOUT_MS = 5000;
export const signal = () => AbortSignal.timeout(TIMEOUT_MS);
export const platformApiUrl = () => process.env.PLATFORM_API_URL;

export function platformClient(token?: string): PlatformClient | null {
  const url = platformApiUrl();
  if (!url) return null;
  return createPlatformClient(url, token ? { Authorization: `Bearer ${token}` } : {});
}

export async function setAccessCookie(token: string, expiresIn: number) {
  const c = accessCookie(token, expiresIn, cookieSecure());
  (await cookies()).set(c.name, c.value, c.options);
}
export async function setChallengeCookie(token: string, expiresIn: number) {
  const c = challengeCookie(token, expiresIn, cookieSecure());
  (await cookies()).set(c.name, c.value, c.options);
}
export async function clearPlatformCookies() {
  const jar = await cookies();
  for (const c of clearedPlatformCookies(cookieSecure())) jar.set(c.name, c.value, c.options);
}
export async function readCookie(name: typeof PLATFORM_ACCESS_COOKIE | typeof PLATFORM_CHALLENGE_COOKIE) {
  return (await cookies()).get(name)?.value;
}

export type AdminSession =
  | { kind: "admin"; me: AdminMe }
  | { kind: "none" }
  | { kind: "expired" } // cookie present, token refused (30 minutes are over, or logged out elsewhere)
  | { kind: "unavailable" };

/** Who is signed in, from GET /auth/me (once per request). */
export const getAdminSession = cache(async (): Promise<AdminSession> => {
  const token = await readCookie(PLATFORM_ACCESS_COOKIE);
  if (!token) return { kind: "none" };
  const client = platformClient(token);
  if (!client) return { kind: "unavailable" };
  try {
    const { data, response } = await client.GET("/platform/v1/auth/me", { cache: "no-store", signal: signal() });
    if (data) return { kind: "admin", me: data };
    return response.status === 401 ? { kind: "expired" } : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
});

export class PlatformUnavailableError extends Error {
  constructor() {
    super("platform api unavailable");
  }
}

/** The signed-in super admin, or a redirect to the platform login. */
export async function requireAdmin(): Promise<AdminMe> {
  const s = await getAdminSession();
  if (s.kind === "none") redirect("/platform/login");
  if (s.kind === "expired") redirect("/platform/login?expired=1");
  if (s.kind === "unavailable") throw new PlatformUnavailableError();
  return s.me;
}

export type CallResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "not_found" }
  | { kind: "invalid"; detail: string } // 409 / 422 / 400: the API's message
  | { kind: "locked" } // 429
  | { kind: "unavailable" };

type Raw<T> = { data?: T; error?: unknown; response: Response };

/** One authenticated call. 401 / 403 -> login. Never throws on network errors (returns "unavailable"). */
export async function pcall<T>(run: (client: PlatformClient) => Promise<Raw<T>>): Promise<CallResult<T>> {
  const token = await readCookie(PLATFORM_ACCESS_COOKIE);
  const client = token ? platformClient(token) : null;
  if (!client) redirect("/platform/login");
  let res: Raw<T>;
  try {
    res = await run(client);
  } catch {
    return { kind: "unavailable" };
  }
  const status = res.response.status;
  if (res.data !== undefined && res.response.ok) return { kind: "ok", data: res.data };
  if (status === 401 || status === 403) redirect("/platform/login?expired=1");
  if (status === 404) return { kind: "not_found" };
  if (status === 429) return { kind: "locked" };
  if (status === 400 || status === 409 || status === 422) return { kind: "invalid", detail: errorDetail(res.error) };
  if (res.response.ok) return { kind: "ok", data: undefined as T }; // 204
  return { kind: "unavailable" };
}

/** For pages: the data, 404 for an unknown id, or null when the API is unavailable (page shows the error state). */
export async function load<T>(run: (client: PlatformClient) => Promise<Raw<T>>): Promise<T | null> {
  const r = await pcall(run);
  if (r.kind === "ok") return r.data;
  if (r.kind === "not_found") notFound();
  return null;
}

/** First readable message from an API error body ({detail: string} or FastAPI validation list). */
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
