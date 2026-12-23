// Auth form validation (zod), shared by the browser forms and the server actions.
// Same rules as the API (apps/api/app/core/passwords.py and users.username); the API stays the real
// check (e.g. its deny-list of common passwords), and its messages are mapped by `apiErrorKey`.
import { z } from "zod";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;
const USERNAME_MAX = 64;

// The API counts characters (code points), not UTF-16 units.
const chars = (v: string) => Array.from(v);

export function newPasswordRule(t: Translate, username?: string) {
  return z
    .string()
    .refine((v) => chars(v).length >= PASSWORD_MIN, t("auth.err.passwordMin", { min: String(PASSWORD_MIN) }))
    .refine((v) => chars(v).length <= PASSWORD_MAX, t("auth.err.passwordMax", { max: String(PASSWORD_MAX) }))
    .refine((v) => new Set(chars(v)).size >= 4, t("auth.err.passwordCommon"))
    .refine((v) => !username || !v.toLowerCase().includes(username.toLowerCase()), t("auth.err.passwordUsername"));
}

export function loginSchema(t: Translate) {
  return z.object({
    username: z.string().trim().min(1, t("auth.err.usernameRequired")).max(USERNAME_MAX, t("auth.err.usernameRequired")),
    password: z.string().min(1, t("auth.err.passwordRequired")).max(PASSWORD_MAX, t("auth.err.invalidLogin")),
  });
}

export function forgotSchema(t: Translate) {
  return z.object({
    username: z.string().trim().min(1, t("auth.err.usernameRequired")).max(USERNAME_MAX, t("auth.err.usernameRequired")),
  });
}

export function changePasswordSchema(t: Translate, username: string) {
  return z
    .object({
      current_password: z.string().min(1, t("auth.err.passwordRequired")),
      new_password: newPasswordRule(t, username),
      confirm_password: z.string(),
    })
    .refine((v) => v.confirm_password === v.new_password, { path: ["confirm_password"], message: t("auth.err.confirm") })
    .refine((v) => v.new_password !== v.current_password, { path: ["new_password"], message: t("auth.err.samePassword") });
}

export function resetPasswordSchema(t: Translate) {
  return z
    .object({
      token: z.string().min(1, t("auth.err.linkInvalid")),
      new_password: newPasswordRule(t),
      confirm_password: z.string(),
    })
    .refine((v) => v.confirm_password === v.new_password, { path: ["confirm_password"], message: t("auth.err.confirm") });
}

/** Field errors keyed by field name (first message per field). */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    out[key] ??= issue.message;
  }
  return out;
}

const API_ERRORS: Record<string, MessageKey> = {
  "password must be at least 10 characters": "auth.err.passwordMin",
  "password must be at most 128 characters": "auth.err.passwordMax",
  "password is too common": "auth.err.passwordCommon",
  "password must not contain the username": "auth.err.passwordUsername",
  "current password is incorrect": "auth.err.currentWrong",
  "new password must be different": "auth.err.samePassword",
  "invalid or expired reset link": "auth.err.linkInvalid",
};

/** i18n key for a 400 message from the auth API, or null for anything unexpected. */
export function apiErrorKey(detail: unknown): MessageKey | null {
  return typeof detail === "string" ? (API_ERRORS[detail] ?? null) : null;
}
