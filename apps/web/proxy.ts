import { NextResponse, type NextRequest } from "next/server";
import { ROLE_COOKIE } from "@/lib/roles";
import { SCHOOL_COOKIE, findTenant } from "@/lib/tenant";

// Prototype school picker: `/any/path?school=<slug>` saves the school in a cookie and
// reloads the path without the query. Switching school signs the user out (per-school logins, RULES R2.1).
// Prefetch requests must never change cookies, or a prefetched link would silently switch school.
// Note: Next strips its own router headers (RSC, Next-Router-Prefetch) before proxy runs, so router
// prefetches can't be detected here. Links that carry `?school=` must be plain <a> (app/login/page.tsx).
// This check covers browser prefetches (Purpose / Sec-Purpose headers).
export function proxy(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("school");
  if (slug === null || isPrefetch(request)) return NextResponse.next();

  const url = request.nextUrl.clone();
  url.searchParams.delete("school");
  const response = NextResponse.redirect(url);
  if (findTenant(slug) && request.cookies.get(SCHOOL_COOKIE)?.value !== slug) {
    response.cookies.set(SCHOOL_COOKIE, slug, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 365 });
    response.cookies.delete(ROLE_COOKIE);
  }
  return response;
}

function isPrefetch(request: NextRequest): boolean {
  const h = request.headers;
  return h.get("purpose") === "prefetch" || (h.get("sec-purpose") ?? "").includes("prefetch");
}

export const config = {
  matcher: ["/((?!_next/|mock/|manifest/|favicon.ico).*)"],
};
