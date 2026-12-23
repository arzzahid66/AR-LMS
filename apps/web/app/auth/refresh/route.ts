import { NextResponse, type NextRequest } from "next/server";
import { refreshPair } from "@/lib/auth/api";
import { REFRESH_COOKIE, clearedCookies, cookieSecure, safeNextPath, tokenCookies } from "@/lib/auth/cookies";
import { SCHOOL_COOKIE, isApiMode, schoolSlug } from "@/lib/tenant";

// A page got 401 from the API (pages can't set cookies): refresh once here, then go back.
// Refresh failed: sign out and go to login. API unreachable: keep the cookies, go to login.
export async function GET(request: NextRequest) {
  const back = (path: string) => NextResponse.redirect(new URL(path, request.url), 303);
  const refresh = request.cookies.get(REFRESH_COOKIE)?.value;
  if (!isApiMode() || !refresh) return back("/login");

  const result = await refreshPair(schoolSlug(request.cookies.get(SCHOOL_COOKIE)?.value), refresh);
  if (result.kind === "unavailable") return back("/login");
  const secure = cookieSecure();
  const response = back(result.kind === "ok" ? safeNextPath(request.nextUrl.searchParams.get("next")) : "/login");
  const cookies = result.kind === "ok" ? tokenCookies(result.pair, secure) : clearedCookies(secure);
  for (const c of cookies) response.cookies.set(c.name, c.value, c.options);
  response.headers.set("Cache-Control", "no-store");
  return response;
}
