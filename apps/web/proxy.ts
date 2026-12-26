import { NextResponse, type NextRequest } from "next/server";
import { refreshPair } from "@/lib/auth/api";
import { ACCESS_COOKIE, AUTH_COOKIES, REFRESH_COOKIE, clearedCookies, cookieSecure, tokenCookies } from "@/lib/auth/cookies";
import { isPlatformHost, isPlatformPath } from "@/lib/platform/host";
import { ROLE_COOKIE } from "@/lib/roles";
import { SCHOOL_COOKIE, findTenant, isApiMode, schoolSlug } from "@/lib/tenant";

// Prototype school picker: `/any/path?school=<slug>` saves the school in a cookie and
// reloads the path without the query. Switching school signs the user out (per-school logins, RULES R2.1).
// Prefetch requests must never change cookies, or a prefetched link would silently switch school.
// Note: Next strips its own router headers (RSC, Next-Router-Prefetch) before proxy runs, so router
// prefetches can't be detected here. Links that carry `?school=` must be plain <a> (app/login/page.tsx).
// This check covers browser prefetches (Purpose / Sec-Purpose headers).
export async function proxy(request: NextRequest) {
  if (isApiMode()) {
    // RULES R9: the Super Admin console lives only on PLATFORM_HOST, and that host serves nothing else.
    // Anything else is a plain 404 (rewrite to a path that does not exist). No school cookie logic on the platform host.
    const onPlatform = isPlatformHost(request.headers.get("host"));
    if (onPlatform && request.nextUrl.pathname === "/") {
      // Absolute URL (a relative Location throws in Next). Host already matched PLATFORM_HOST above; scheme from the request URL.
      return NextResponse.redirect(`${request.nextUrl.protocol}//${request.headers.get("host")}/platform`, 307);
    }
    if (isPlatformPath(request.nextUrl.pathname) !== onPlatform) return notFoundResponse(request);
    if (onPlatform) return NextResponse.next();
  }
  // The service worker: the same file for everyone. A background update check must never rotate tokens.
  if (request.nextUrl.pathname === "/sw.js") return NextResponse.next();
  const slug = request.nextUrl.searchParams.get("school");
  if (isPrefetch(request)) return NextResponse.next();
  if (slug === null) return isApiMode() ? refreshIfNeeded(request) : NextResponse.next();

  const url = request.nextUrl.clone();
  url.searchParams.delete("school");
  const response = NextResponse.redirect(url);
  if (isSchoolSlug(slug) && request.cookies.get(SCHOOL_COOKIE)?.value !== slug) {
    response.cookies.set(SCHOOL_COOKIE, slug, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 365 });
    response.cookies.delete(ROLE_COOKIE);
    for (const name of AUTH_COOKIES) response.cookies.delete(name); // tokens belong to one school
  }
  return response;
}

function notFoundResponse(request: NextRequest) {
  const url = request.nextUrl.clone();
  url.pathname = "/__not_found";
  url.search = "";
  return NextResponse.rewrite(url, { status: 404 });
}

// API mode: the access cookie expires a minute before the token. When it is gone but the refresh
// cookie is still here, rotate the pair (one call per token, lib/auth/single-flight.ts) and hand the
// new access token to this request too, so the page renders signed in. Refresh refused: sign out.
// API unreachable: leave the cookies alone (the page shows its error state).
// Never on prefetches (skipped above): a prefetch response's Set-Cookie may be dropped, which would
// leave the browser with a dead refresh token.
// Only on GET page loads: server actions (POST) and the refresh route set cookies themselves, and two
// Set-Cookie headers for one name on one response could leave the browser with a dead token.
async function refreshIfNeeded(request: NextRequest) {
  if (request.method !== "GET" || request.nextUrl.pathname === "/auth/refresh") return NextResponse.next();
  const refresh = request.cookies.get(REFRESH_COOKIE)?.value;
  if (!refresh || request.cookies.get(ACCESS_COOKIE)) return NextResponse.next();

  const result = await refreshPair(schoolSlug(request.cookies.get(SCHOOL_COOKIE)?.value), refresh);
  if (result.kind === "unavailable") return NextResponse.next();
  const cookies = result.kind === "ok" ? tokenCookies(result.pair, cookieSecure()) : clearedCookies(cookieSecure());
  for (const c of cookies) {
    if (c.value) request.cookies.set(c.name, c.value);
    else request.cookies.delete(c.name);
  }
  const response = NextResponse.next({ request });
  for (const c of cookies) response.cookies.set(c.name, c.value, c.options);
  return response;
}

// Mock mode: only the mock schools. API mode: any well-formed slug; the API decides (unknown → not-found page).
function isSchoolSlug(slug: string): boolean {
  if (!process.env.API_URL) return Boolean(findTenant(slug));
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug);
}

function isPrefetch(request: NextRequest): boolean {
  const h = request.headers;
  return h.get("purpose") === "prefetch" || (h.get("sec-purpose") ?? "").includes("prefetch");
}

export const config = {
  matcher: ["/((?!_next/|mock/|manifest/|favicon.ico).*)"],
};
