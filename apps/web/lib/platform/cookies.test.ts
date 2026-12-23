import { describe, expect, it } from "vitest";
import { ACCESS_COOKIE } from "@/lib/auth/cookies";
import { PLATFORM_ACCESS_COOKIE, accessCookie, challengeCookie, clearedPlatformCookies } from "./cookies";

describe("platform cookies", () => {
  it("use their own name, the /platform path, httpOnly and SameSite=Strict", () => {
    const c = accessCookie("tok", 1800, true);
    expect(c.name).toBe(PLATFORM_ACCESS_COOKIE);
    expect(c.name).not.toBe(ACCESS_COOKIE);
    expect(c.options).toMatchObject({ httpOnly: true, secure: true, sameSite: "strict", path: "/platform" });
    expect(c.options.maxAge).toBeGreaterThan(1800);
  });
  it("challenge lives as long as the challenge", () => {
    expect(challengeCookie("c", 300, false).options).toMatchObject({ maxAge: 300, secure: false });
  });
  it("clearing expires both", () => {
    expect(clearedPlatformCookies(true).map((c) => [c.value, c.options.maxAge])).toEqual([["", 0], ["", 0]]);
  });
});
