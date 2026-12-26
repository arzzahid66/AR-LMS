"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { cookies } from "next/headers";
import {
  authClient,
  callWithAuth,
  clearTokenCookies,
  currentSlug,
  requireUser,
  setTokenCookies,
  signal,
} from "@/lib/auth/api";
import { REFRESH_COOKIE } from "@/lib/auth/cookies";
import type { AuthFormState } from "@/lib/auth/form-state";
import { PASSWORD_MAX, PASSWORD_MIN, apiErrorKey, changePasswordSchema, fieldErrors, forgotSchema, loginSchema, resetPasswordSchema } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";
import { LEAVING_COOKIE } from "@/lib/parent/push";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { isApiMode } from "@/lib/tenant";

// API-mode auth actions (M1). Mock mode keeps the role buttons (lib/auth-actions.ts) and refuses these.
// Every input is validated again here with the same zod rules as the form.

const field = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

/** This phone's push address, sent by the browser with sign-in and sign-out (M3): alerts stop for others. */
function pushEndpoint(formData: FormData | undefined): string | null {
  const value = formData ? field(formData, "push_endpoint") : "";
  return value.startsWith("https://") && value.length <= 2000 ? value : null;
}

const LIMITS = { min: String(PASSWORD_MIN), max: String(PASSWORD_MAX) };

async function requireApiMode() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

export async function login(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const parsed = loginSchema(t).safeParse({ username: field(formData, "username"), password: field(formData, "password") });
  const values = { username: field(formData, "username") };
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };

  const client = authClient(await currentSlug());
  if (!client) return { error: t("auth.err.unavailable"), values };
  let mustChange: boolean;
  try {
    const body = { ...parsed.data, push_endpoint: pushEndpoint(formData) };
    const { data, error, response } = await client.POST("/api/v1/auth/login", { body, signal: signal() });
    // 403 is also "school suspended": only this text means an expired temporary password.
    const detail = (error as { detail?: unknown } | undefined)?.detail;
    if (response.status === 403 && typeof detail === "string" && detail.startsWith("this temporary password has expired")) return { error: t("auth.err.expired"), values };
    // One text for a wrong password and a locked account: the API does not tell them apart.
    if (response.status === 401) return { error: t("auth.err.schoolLogin"), values };
    if (response.status === 503) return { error: t("auth.err.busy"), values };
    if (!data) return { error: t("auth.err.unavailable"), values };
    await setTokenCookies(data);
    (await cookies()).delete(LEAVING_COOKIE); // an earlier sign-out on this phone is over
    mustChange = data.must_change_password;
  } catch {
    return { error: t("auth.err.unavailable"), values };
  }
  redirect(mustChange ? "/change-password" : "/home");
}

export async function logout(formData?: FormData): Promise<void> {
  await requireApiMode();
  const jar = await cookies();
  try {
    // Revokes the refresh token on the API. The access token dies on its own within 15 minutes.
    // The token is read at call time: an expired access token is refreshed first, which rotates it.
    await callWithAuth((c) => {
      const body = { refresh_token: jar.get(REFRESH_COOKIE)?.value ?? null, push_endpoint: pushEndpoint(formData) };
      return c.POST("/api/v1/auth/logout", { body, signal: signal() });
    });
  } catch (error) {
    unstable_rethrow(error); // redirect() from callWithAuth: already signed out
    // API unreachable: still sign this browser out.
  }
  await clearTokenCookies();
  redirect("/login");
}

export async function changePassword(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const me = await requireUser("/change-password", { allowMustChange: true });
  const parsed = changePasswordSchema(t, me.username).safeParse({
    current_password: field(formData, "current_password"),
    new_password: field(formData, "new_password"),
    confirm_password: field(formData, "confirm_password"),
  });
  if (!parsed.success) return { fields: fieldErrors(parsed.error) };

  try {
    const { data, error, response } = await callWithAuth((c) =>
      c.POST("/api/v1/auth/change-password", {
        body: { current_password: parsed.data.current_password, new_password: parsed.data.new_password },
        signal: signal(),
      }),
    );
    if (response.status === 400) {
      const key = apiErrorKey((error as { detail?: unknown } | undefined)?.detail);
      if (key === "auth.err.currentWrong") return { fields: { current_password: t(key) } };
      return key ? { fields: { new_password: t(key, LIMITS) } } : { error: t("auth.err.generic") };
    }
    if (response.status === 503) return { error: t("auth.err.busy") };
    if (!data) return { error: t("auth.err.unavailable") };
    await setTokenCookies(data); // all earlier tokens are dead now
  } catch (error) {
    unstable_rethrow(error);
    return { error: t("auth.err.unavailable") };
  }
  redirect("/home");
}

export async function forgotPassword(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const parsed = forgotSchema(t).safeParse({ username: field(formData, "username") });
  const values = { username: field(formData, "username") };
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const client = authClient(await currentSlug());
  if (!client) return { error: t("auth.err.unavailable"), values };
  try {
    const { response } = await client.POST("/api/v1/auth/forgot-password", { body: parsed.data, signal: signal() });
    // The API answers 202 whether or not the account exists; so does this screen.
    return response.status === 202 ? { done: true } : { error: t("auth.err.unavailable"), values };
  } catch {
    return { error: t("auth.err.unavailable"), values };
  }
}

export async function resetPassword(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const parsed = resetPasswordSchema(t).safeParse({
    token: field(formData, "token"),
    new_password: field(formData, "new_password"),
    confirm_password: field(formData, "confirm_password"),
  });
  if (!parsed.success) {
    const fields = fieldErrors(parsed.error);
    return fields.token ? { error: fields.token } : { fields };
  }
  const client = authClient(await currentSlug());
  if (!client) return { error: t("auth.err.unavailable") };
  try {
    const { error, response } = await client.POST("/api/v1/auth/reset-password", {
      body: { token: parsed.data.token, new_password: parsed.data.new_password },
      signal: signal(),
    });
    if (response.ok) return { done: true };
    if (response.status === 401) return { error: t("auth.err.linkInvalid") }; // an office reset came first
    if (response.status === 503) return { error: t("auth.err.busy") };
    if (response.status === 400) {
      const key = apiErrorKey((error as { detail?: unknown } | undefined)?.detail);
      if (key === "auth.err.linkInvalid") return { error: t(key) };
      return key ? { fields: { new_password: t(key, LIMITS) } } : { error: t("auth.err.generic") };
    }
    return { error: t("auth.err.unavailable") };
  } catch {
    return { error: t("auth.err.unavailable") };
  }
}
