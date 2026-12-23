import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { apiErrorKey, changePasswordSchema, fieldErrors, loginSchema, resetPasswordSchema } from "./schemas";

const t = getT();
const errorsOf = (r: { success: boolean; error?: Parameters<typeof fieldErrors>[0] }) => (r.success || !r.error ? {} : fieldErrors(r.error));

describe("auth schemas match the API password rules", () => {
  it("login needs both fields; the username is trimmed, the password is not", () => {
    expect(errorsOf(loginSchema(t).safeParse({ username: " ", password: "" }))).toEqual({
      username: t("auth.err.usernameRequired"),
      password: t("auth.err.passwordRequired"),
    });
    const ok = loginSchema(t).safeParse({ username: " admin ", password: " pass " });
    expect(ok.success && ok.data).toEqual({ username: "admin", password: " pass " });
  });

  const change = (new_password: string, extra: Partial<Record<string, string>> = {}) =>
    errorsOf(changePasswordSchema(t, "Teacher").safeParse({ current_password: "old-pass-123", new_password, confirm_password: new_password, ...extra }));

  it("new password: 10 to 128 characters (counted like the API)", () => {
    expect(change("short-pw1").new_password).toBe(t("auth.err.passwordMin", { min: "10" }));
    expect(change("a1b2c3d4e5")).toEqual({});
    expect(change("abcd".repeat(32) + "e").new_password).toBe(t("auth.err.passwordMax", { max: "128" }));
    expect(change("abcd".repeat(32))).toEqual({});
    expect(change("😀😀😀😀😀ab").new_password).toBeDefined(); // 7 characters, 12 UTF-16 units
  });

  it("new password: fewer than 4 different characters is too common; no username (any case)", () => {
    expect(change("aaaaabbbbb").new_password).toBe(t("auth.err.passwordCommon"));
    expect(change("my-TEACHER-pass").new_password).toBe(t("auth.err.passwordUsername"));
  });

  it("confirm must match and the new password must differ from the current one", () => {
    expect(change("good-pass-2027", { confirm_password: "other" }).confirm_password).toBe(t("auth.err.confirm"));
    expect(change("old-pass-123").new_password).toBe(t("auth.err.samePassword"));
  });

  it("reset needs the token from the link", () => {
    const r = resetPasswordSchema(t).safeParse({ token: "", new_password: "good-pass-2027", confirm_password: "good-pass-2027" });
    expect(errorsOf(r).token).toBe(t("auth.err.linkInvalid"));
  });

  it("maps the API's 400 messages; unknown ones stay generic", () => {
    expect(apiErrorKey("password is too common")).toBe("auth.err.passwordCommon");
    expect(apiErrorKey("current password is incorrect")).toBe("auth.err.currentWrong");
    expect(apiErrorKey("invalid or expired reset link")).toBe("auth.err.linkInvalid");
    expect(apiErrorKey("something else")).toBeNull();
    expect(apiErrorKey(undefined)).toBeNull();
  });
});
