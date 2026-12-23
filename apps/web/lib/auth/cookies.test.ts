import { describe, expect, it } from "vitest";
import { ACCESS_COOKIE, REFRESH_COOKIE, clearedCookies, cookieSecure, safeNextPath, tokenCookies } from "./cookies";

const pair = { access_token: "at", expires_in: 900, refresh_token: "rt", refresh_expires_in: 1_209_600 };

describe("token cookies", () => {
  it("are httpOnly, SameSite=Lax, path / and expire with the tokens (access a minute early)", () => {
    const [access, refresh] = tokenCookies(pair, true);
    expect(access).toEqual({ name: ACCESS_COOKIE, value: "at", options: { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 840 } });
    expect(refresh).toEqual({ name: REFRESH_COOKIE, value: "rt", options: { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 1_209_600 } });
  });

  it("never get a zero or negative lifetime from a short token", () => {
    expect(tokenCookies({ ...pair, expires_in: 45 }, true)[0].options.maxAge).toBe(30);
    expect(tokenCookies({ ...pair, expires_in: 10 }, true)[0].options.maxAge).toBe(10);
  });

  it("are Secure unless FSS_ENV=local", () => {
    expect(cookieSecure({})).toBe(true);
    expect(cookieSecure({ FSS_ENV: "production" })).toBe(true);
    expect(cookieSecure({ NODE_ENV: "development" })).toBe(true);
    expect(cookieSecure({ FSS_ENV: "local" })).toBe(false);
    expect(tokenCookies(pair, false).every((c) => c.options.secure === false && c.options.httpOnly)).toBe(true);
  });

  it("sign-out clears both with the same attributes", () => {
    const cleared = clearedCookies(true);
    expect(cleared.map((c) => c.name)).toEqual([ACCESS_COOKIE, REFRESH_COOKIE]);
    expect(cleared.every((c) => c.value === "" && c.options.maxAge === 0 && c.options.httpOnly && c.options.secure)).toBe(true);
  });
});

describe("safeNextPath (no open redirect after refresh)", () => {
  it("keeps same-site paths", () => {
    expect(safeNextPath("/home")).toBe("/home");
    expect(safeNextPath("/change-password?x=1")).toBe("/change-password?x=1");
  });
  it.each([null, undefined, "", "home", "//evil.example/x", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "/\t/evil.example"])(
    "falls back to / for %s",
    (value) => {
      expect(safeNextPath(value)).toBe("/");
    },
  );
});
