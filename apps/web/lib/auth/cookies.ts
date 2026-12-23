// Session cookies for API mode (M1). Pure helpers: no Next.js imports, so they are unit-tested.
// Both tokens live only in httpOnly cookies set by the Next.js server; browser JS never sees them.

export const ACCESS_COOKIE = "fss_at";
export const REFRESH_COOKIE = "fss_rt";
export const AUTH_COOKIES = [ACCESS_COOKIE, REFRESH_COOKIE] as const;

/** The access cookie expires this long before the token, so the proxy refreshes before the API says 401. */
export const ACCESS_EARLY_SECONDS = 60;

export type CookieSpec = {
  name: string;
  value: string;
  options: { httpOnly: true; secure: boolean; sameSite: "lax"; path: "/"; maxAge: number };
};

type TokenPairLike = { access_token: string; expires_in: number; refresh_token: string; refresh_expires_in: number };

/**
 * Secure everywhere except the local dev stack (FSS_ENV=local), where the portal runs on plain
 * http://<school>.localhost. Any other value, or none, means Secure.
 */
export function cookieSecure(env: Record<string, string | undefined> = process.env): boolean {
  return env.FSS_ENV !== "local";
}

function spec(name: string, value: string, maxAge: number, secure: boolean): CookieSpec {
  return { name, value, options: { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge } };
}

/** Both cookies for a fresh token pair from login, refresh or change-password. */
export function tokenCookies(pair: TokenPairLike, secure: boolean): CookieSpec[] {
  const accessAge = Math.max(pair.expires_in - ACCESS_EARLY_SECONDS, Math.min(pair.expires_in, 30));
  return [
    spec(ACCESS_COOKIE, pair.access_token, accessAge, secure),
    spec(REFRESH_COOKIE, pair.refresh_token, pair.refresh_expires_in, secure),
  ];
}

/** Cookies that sign the browser out (same attributes, empty value, expired). */
export function clearedCookies(secure: boolean): CookieSpec[] {
  return AUTH_COOKIES.map((name) => spec(name, "", 0, secure));
}

/**
 * A same-site path to go back to after a refresh, or "/". Blocks open redirects such as
 * "//evil.example", "/\\evil.example" or "https://evil.example".
 */
export function safeNextPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  try {
    const url = new URL(value, "https://base.invalid");
    return url.origin === "https://base.invalid" ? `${url.pathname}${url.search}` : "/";
  } catch {
    return "/";
  }
}
