// Platform (Super Admin) session cookies. Pure helpers (unit-tested). Names differ from the school
// cookies (lib/auth/cookies.ts) and the path is /platform, so a school's tokens are never sent here and
// ours never go to a school page. httpOnly + SameSite=Strict: browser JS cannot read them.

export const PLATFORM_ACCESS_COOKIE = "fss_platform_at";
export const PLATFORM_CHALLENGE_COOKIE = "fss_platform_ch";
export const PLATFORM_COOKIES = [PLATFORM_ACCESS_COOKIE, PLATFORM_CHALLENGE_COOKIE] as const;

/** The access cookie outlives the 30-minute token a little, so an expired session shows "signed out" (401) and not a blank login. */
export const PLATFORM_COOKIE_GRACE_SECONDS = 300;

export type PlatformCookieSpec = {
  name: string;
  value: string;
  options: { httpOnly: true; secure: boolean; sameSite: "strict"; path: "/platform"; maxAge: number };
};

function spec(name: string, value: string, maxAge: number, secure: boolean): PlatformCookieSpec {
  return { name, value, options: { httpOnly: true, secure, sameSite: "strict", path: "/platform", maxAge } };
}

export const accessCookie = (token: string, expiresIn: number, secure: boolean) =>
  spec(PLATFORM_ACCESS_COOKIE, token, expiresIn + PLATFORM_COOKIE_GRACE_SECONDS, secure);

/** Step 1 (password) done: the 5-minute challenge waits here for the 6-digit code. */
export const challengeCookie = (token: string, expiresIn: number, secure: boolean) =>
  spec(PLATFORM_CHALLENGE_COOKIE, token, expiresIn, secure);

export const clearedPlatformCookies = (secure: boolean) => PLATFORM_COOKIES.map((n) => spec(n, "", 0, secure));
