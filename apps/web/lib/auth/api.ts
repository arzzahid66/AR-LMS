import "server-only";
import { createHash } from "node:crypto";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createApiClient, type ApiClient, type components } from "@fss/api-client";
import { ACCESS_COOKIE, REFRESH_COOKIE, clearedCookies, cookieSecure, tokenCookies } from "@/lib/auth/cookies";
import { createRefresher, type Refresher } from "@/lib/auth/single-flight";
import { SCHOOL_COOKIE, schoolHeaders, schoolSlug } from "@/lib/tenant";

// Server-side auth for API mode (M1). The browser only ever holds httpOnly cookies; every API call
// with a token happens here, on the Next.js server.

export type TokenPair = components["schemas"]["TokenPair"];
export type Me = components["schemas"]["Me"];

export const TIMEOUT_MS = 5000;
export const signal = () => AbortSignal.timeout(TIMEOUT_MS);

/** API client for one school; `accessToken` adds the bearer header. Null when no school can be asked for. */
export function authClient(slug: string, accessToken?: string): ApiClient | null {
  const apiUrl = process.env.API_URL;
  const headers = schoolHeaders(slug);
  if (!apiUrl || !headers) return null;
  return createApiClient(apiUrl, accessToken ? { ...headers, Authorization: `Bearer ${accessToken}` } : headers);
}

export type RefreshResult = { kind: "ok"; pair: TokenPair } | { kind: "invalid" } | { kind: "unavailable" };

// Shared by the proxy, route handlers and server actions (they may be separate bundles in one process).
const REFRESHER_KEY = Symbol.for("fss.auth.refresher");
const globalRefresher = globalThis as typeof globalThis & { [REFRESHER_KEY]?: Refresher<RefreshResult> };
const refresher = (globalRefresher[REFRESHER_KEY] ??= createRefresher<RefreshResult>(20_000));

/** Rotate the refresh token, at most one call per token at a time (see single-flight.ts). */
export function refreshPair(slug: string, refreshToken: string): Promise<RefreshResult> {
  const key = `${slug}:${createHash("sha256").update(refreshToken).digest("hex")}`;
  return refresher(key, async () => {
    const client = authClient(slug);
    if (!client) return { kind: "invalid" };
    try {
      const { data, response } = await client.POST("/api/v1/auth/refresh", {
        body: { refresh_token: refreshToken },
        signal: signal(),
      });
      if (data) return { kind: "ok", pair: data };
      return response.status === 401 ? { kind: "invalid" } : { kind: "unavailable" };
    } catch {
      return { kind: "unavailable" };
    }
  });
}

/** Current school slug from the request cookies (server components, actions, route handlers). */
export async function currentSlug(): Promise<string> {
  return schoolSlug((await cookies()).get(SCHOOL_COOKIE)?.value);
}

/** Who this tab's kept data belongs to: the school and the user. */
export async function sessionOwner(userId: string): Promise<string> {
  return `${await currentSlug()}:${userId}`;
}

/** Set both token cookies (server actions and route handlers only). */
export async function setTokenCookies(pair: TokenPair): Promise<void> {
  const jar = await cookies();
  for (const c of tokenCookies(pair, cookieSecure())) jar.set(c.name, c.value, c.options);
}

export async function clearTokenCookies(): Promise<void> {
  const jar = await cookies();
  for (const c of clearedCookies(cookieSecure())) jar.set(c.name, c.value, c.options);
}

export type Session =
  | { kind: "user"; me: Me }
  | { kind: "none" } // not signed in
  | { kind: "expired" } // the refresh route can fix it
  | { kind: "unavailable" };

/** Who is signed in, from GET /auth/me (deduplicated per request). Never refreshes: a page can't set cookies. */
export const getSession = cache(async (): Promise<Session> => {
  const jar = await cookies();
  const access = jar.get(ACCESS_COOKIE)?.value;
  const refresh = jar.get(REFRESH_COOKIE)?.value;
  if (!access) return refresh ? { kind: "expired" } : { kind: "none" };
  const client = authClient(await currentSlug(), access);
  if (!client) return { kind: "none" };
  try {
    const { data, response } = await client.GET("/api/v1/auth/me", { cache: "no-store", signal: signal() });
    if (data) return { kind: "user", me: data };
    if (response.status === 401) return refresh ? { kind: "expired" } : { kind: "none" };
    return { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
});

export class AuthUnavailableError extends Error {
  constructor() {
    super("auth unavailable");
  }
}

/**
 * The signed-in user for a page at `path`, or a redirect: to login, to the refresh route, or to the
 * first-login password change (which blocks every other signed-in page).
 */
export async function requireUser(path: string, { allowMustChange = false } = {}): Promise<Me> {
  const session = await getSession();
  if (session.kind === "none") redirect("/login");
  if (session.kind === "expired") redirect(`/auth/refresh?next=${encodeURIComponent(path)}`);
  if (session.kind === "unavailable") throw new AuthUnavailableError();
  if (session.me.must_change_password && !allowMustChange) redirect("/change-password");
  return session.me;
}

type ApiCall<T> = (client: ApiClient) => Promise<{ data?: T; error?: unknown; response: Response }>;

/**
 * Run an authenticated API call from a server action: on 401, refresh once (single-flight), store the
 * new cookies and retry once. If that fails too, the browser is signed out and sent to login.
 */
export async function callWithAuth<T>(call: ApiCall<T>): Promise<{ data?: T; error?: unknown; response: Response }> {
  const slug = await currentSlug();
  const jar = await cookies();
  const access = jar.get(ACCESS_COOKIE)?.value;
  const refresh = jar.get(REFRESH_COOKIE)?.value;

  if (access) {
    const client = authClient(slug, access);
    if (!client) redirect("/login");
    const first = await call(client);
    if (first.response.status !== 401) return first;
  }
  if (refresh) {
    const result = await refreshPair(slug, refresh);
    if (result.kind === "unavailable") throw new AuthUnavailableError();
    if (result.kind === "ok") {
      await setTokenCookies(result.pair);
      const client = authClient(slug, result.pair.access_token);
      if (client) {
        const retry = await call(client);
        if (retry.response.status !== 401) return retry;
      }
    }
  }
  await clearTokenCookies();
  redirect("/login");
}
