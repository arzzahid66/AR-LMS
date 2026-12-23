"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";
import {
  PLATFORM_ACCESS_COOKIE,
  PLATFORM_CHALLENGE_COOKIE,
} from "@/lib/platform/cookies";
import {
  UUID_RE,
  clearPlatformCookies,
  platformClient,
  pcall,
  readCookie,
  setAccessCookie,
  setChallengeCookie,
  signal,
  type CallResult,
} from "@/lib/platform/api";
import {
  FLAG_KEY_RE,
  MODULE_KEYS,
  brandingSchema,
  createSchoolSchema,
  flagSchema,
  loginSchema,
  planSchema,
  reasonSchema,
  totpSchema,
} from "@/lib/platform/schemas";
import { isPlatformRequest } from "@/lib/platform/request";

// Super Admin server actions (API mode only). Every input is validated again here with the same zod rules
// as the form. Tokens never leave the server: cookies are httpOnly, the API is called from here.

const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};

// Server actions are POSTable on any host with a Next-Action header, so every action checks the host itself.
async function requirePlatformHost() {
  if (!(await isPlatformRequest())) notFound();
}

/** A failed API call as a form message (the API's own text for 409/422, in English). */
function failure(r: Exclude<CallResult<unknown>, { kind: "ok" }>, values?: Record<string, string>): AuthFormState {
  const t = getT();
  if (r.kind === "unavailable") return { error: t("platform.err.unavailable"), values };
  if (r.kind === "not_found") return { error: t("platform.err.notFound"), values };
  if (r.kind === "locked") return { error: t("platform.err.locked"), values };
  return { error: r.detail ? t("platform.err.rejected", { detail: r.detail }) : t("platform.err.generic"), values };
}

// ---- sign in (2 steps) and out ---------------------------------------------------------------

export async function platformLogin(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requirePlatformHost();
  const t = getT();
  const values = { email: field(formData, "email") };
  const parsed = loginSchema(t).safeParse({ email: values.email, password: field(formData, "password") });
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const client = platformClient();
  if (!client) return { error: t("platform.err.unavailable"), values };
  try {
    const { data, response } = await client.POST("/platform/v1/auth/login", { body: parsed.data, signal: signal() });
    if (response.status === 401) return { error: t("platform.err.invalidLogin"), values };
    if (response.status === 429) return { error: t("platform.err.locked"), values };
    if (!data) return { error: t("platform.err.unavailable"), values };
    await setChallengeCookie(data.challenge_token, data.expires_in);
  } catch {
    return { error: t("platform.err.unavailable"), values };
  }
  redirect("/platform/login");
}

export async function platformTotp(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requirePlatformHost();
  const t = getT();
  const parsed = totpSchema(t).safeParse({ code: field(formData, "code") });
  if (!parsed.success) return { fields: fieldErrors(parsed.error) };
  const challenge = await readCookie(PLATFORM_CHALLENGE_COOKIE);
  if (!challenge) redirect("/platform/login?step=expired");
  const client = platformClient();
  if (!client) return { error: t("platform.err.unavailable") };
  try {
    const { data, response } = await client.POST("/platform/v1/auth/totp", {
      body: { challenge_token: challenge, code: parsed.data.code },
      signal: signal(),
    });
    if (response.status === 429) return { error: t("platform.err.locked") };
    if (response.status === 401) return { error: t("platform.err.invalidCode") };
    if (!data) return { error: t("platform.err.unavailable") };
    await clearPlatformCookies(); // drops the challenge; the access cookie is set next
    await setAccessCookie(data.access_token, data.expires_in);
  } catch {
    return { error: t("platform.err.unavailable") };
  }
  redirect("/platform");
}

/** Back from the code step to the password step. */
export async function platformCancelLogin(): Promise<void> {
  await requirePlatformHost();
  await clearPlatformCookies();
  redirect("/platform/login");
}

export async function platformLogout(): Promise<void> {
  await requirePlatformHost();
  const token = await readCookie(PLATFORM_ACCESS_COOKIE);
  const client = platformClient(token);
  if (client) {
    try {
      await client.POST("/platform/v1/auth/logout", { signal: signal() }); // kills every session of this admin
    } catch {
      // API unreachable: still sign this browser out
    }
  }
  await clearPlatformCookies();
  redirect("/platform/login");
}

// ---- schools ----------------------------------------------------------------------------------

const asId = (v: string) => (UUID_RE.test(v) ? v : null);

export async function createSchool(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requirePlatformHost();
  const t = getT();
  const raw = Object.fromEntries(
    ["slug", "host", "name", "short_name", "primary_color", "primary_foreground_color", "status", "plan_id", "admin_username", "admin_email"].map((n) => [n, field(formData, n)]),
  );
  const parsed = createSchoolSchema(t).safeParse(raw);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const planId = parsed.data.plan_id;
  if (planId && !asId(planId)) return { error: t("platform.err.generic"), values: raw };
  const r = await pcall((c) => c.POST("/platform/v1/schools", { body: { ...parsed.data, plan_id: planId }, signal: signal() }));
  if (r.kind !== "ok") return failure(r, raw);
  revalidatePath("/platform", "layout");
  return {
    done: true,
    data: {
      school_id: r.data.school.id,
      name: r.data.school.name,
      slug: r.data.school.slug,
      host: r.data.school.primary_host ?? "",
      admin_username: r.data.admin_username,
      temporary_password: r.data.temporary_password, // shown once, never stored by us
    },
  };
}

async function schoolStatus(action: "suspend" | "reactivate", formData: FormData): Promise<AuthFormState> {
  await requirePlatformHost();
  const t = getT();
  const id = asId(field(formData, "school_id"));
  const parsed = reasonSchema(t).safeParse({ reason: field(formData, "reason") });
  if (!id) return { error: t("platform.err.generic") };
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: { reason: field(formData, "reason") } };
  const path = action === "suspend" ? "/platform/v1/schools/{tenant_id}/suspend" : "/platform/v1/schools/{tenant_id}/reactivate";
  const r = await pcall((c) => c.POST(path, { params: { path: { tenant_id: id } }, body: parsed.data, signal: signal() }));
  if (r.kind !== "ok") return failure(r, { reason: parsed.data.reason });
  revalidatePath("/platform", "layout");
  return { done: true };
}
export const suspendSchool = async (_p: AuthFormState, fd: FormData) => schoolStatus("suspend", fd);
export const reactivateSchool = async (_p: AuthFormState, fd: FormData) => schoolStatus("reactivate", fd);

export async function assignPlan(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requirePlatformHost();
  const t = getT();
  const id = asId(field(formData, "school_id"));
  const planId = asId(field(formData, "plan_id"));
  if (!id || !planId) return { fields: { plan_id: t("platform.err.pickPlan") } };
  const r = await pcall((c) => c.PUT("/platform/v1/schools/{tenant_id}/plan", { params: { path: { tenant_id: id } }, body: { plan_id: planId }, signal: signal() }));
  if (r.kind !== "ok") return failure(r);
  revalidatePath("/platform", "layout");
  return { done: true };
}

/** Per-school module override (on/off). Returns an error message or null. */
export async function setSchoolModule(schoolId: string, moduleKey: string, enabled: boolean): Promise<string | null> {
  await requirePlatformHost();
  const id = asId(schoolId);
  if (!id || !(MODULE_KEYS as readonly string[]).includes(moduleKey)) return getT()("platform.err.generic");
  // Keep the module's current limits: the override replaces them.
  const current = await pcall((c) => c.GET("/platform/v1/schools/{tenant_id}", { params: { path: { tenant_id: id } }, signal: signal() }));
  if (current.kind !== "ok") return failure(current).error ?? getT()("platform.err.generic");
  const limits = current.data.modules.find((m) => m.module_key === moduleKey)?.limits ?? {};
  const r = await pcall((c) =>
    c.PUT("/platform/v1/schools/{tenant_id}/modules/{module_key}", {
      params: { path: { tenant_id: id, module_key: moduleKey } },
      body: { enabled, limits },
      signal: signal(),
    }),
  );
  if (r.kind !== "ok") return failure(r).error ?? getT()("platform.err.generic");
  revalidatePath("/platform", "layout");
  return null;
}

export async function updateBranding(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requirePlatformHost();
  const t = getT();
  const id = asId(field(formData, "school_id"));
  const raw = Object.fromEntries(["name", "short_name", "primary_color", "primary_foreground_color", "logo_url"].map((n) => [n, field(formData, n)]));
  const parsed = brandingSchema(t).safeParse({ ...raw, show_powered_by: formData.get("show_powered_by") === "on" ? "on" : undefined });
  if (!id) return { error: t("platform.err.generic") };
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const { logo_url, show_powered_by, ...rest } = parsed.data;
  const body = { ...rest, show_powered_by: show_powered_by === "on", ...(logo_url ? { logo_url, clear_logo: false } : { clear_logo: true }) };
  const r = await pcall((c) => c.PATCH("/platform/v1/schools/{tenant_id}/branding", { params: { path: { tenant_id: id } }, body, signal: signal() }));
  if (r.kind !== "ok") return failure(r, raw);
  revalidatePath("/platform", "layout");
  return { done: true };
}

// ---- plans ------------------------------------------------------------------------------------

function planBody(formData: FormData, cap: string) {
  const modules: Record<string, Record<string, never>> = {};
  for (const key of MODULE_KEYS) if (formData.get(`module_${key}`) === "on") modules[key] = {};
  return { modules, limits: { students_cap: Number(cap) } };
}

export async function createPlan(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requirePlatformHost();
  const t = getT();
  const raw = { key: field(formData, "key"), name: field(formData, "name"), students_cap: field(formData, "students_cap") };
  const parsed = planSchema(t, true).safeParse(raw);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const r = await pcall((c) =>
    c.POST("/platform/v1/plans", { body: { key: parsed.data.key ?? "", name: parsed.data.name, ...planBody(formData, parsed.data.students_cap) }, signal: signal() }),
  );
  if (r.kind !== "ok") return failure(r, raw);
  revalidatePath("/platform/plans");
  return { done: true };
}

export async function updatePlan(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requirePlatformHost();
  const t = getT();
  const id = asId(field(formData, "plan_id"));
  const raw = { name: field(formData, "name"), students_cap: field(formData, "students_cap") };
  const parsed = planSchema(t, false).safeParse(raw);
  if (!id) return { error: t("platform.err.generic") };
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const r = await pcall((c) =>
    c.PATCH("/platform/v1/plans/{plan_id}", {
      params: { path: { plan_id: id } },
      body: { name: parsed.data.name, is_active: formData.get("is_active") === "on", ...planBody(formData, parsed.data.students_cap) },
      signal: signal(),
    }),
  );
  if (r.kind !== "ok") return failure(r, raw);
  revalidatePath("/platform/plans");
  return { done: true };
}

// ---- feature flags ----------------------------------------------------------------------------

export async function createFlag(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requirePlatformHost();
  const t = getT();
  const raw = { key: field(formData, "key"), description: field(formData, "description") };
  const parsed = flagSchema(t).safeParse(raw);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const r = await pcall((c) => c.POST("/platform/v1/flags", { body: parsed.data, signal: signal() }));
  if (r.kind !== "ok") return failure(r, raw);
  revalidatePath("/platform/feature-flags");
  return { done: true };
}

const STAGES = ["off", "pilot", "general", "retired"] as const;

/** Change a flag's stage. Returns an error message or null. */
export async function setFlagStage(key: string, stage: string, reason: string): Promise<string | null> {
  await requirePlatformHost();
  const t = getT();
  if (!(STAGES as readonly string[]).includes(stage) || !FLAG_KEY_RE.test(key)) return t("platform.err.generic");
  const why = reason.trim();
  if (why !== "" && why.length < 3) return t("platform.err.reason", { min: "3" });
  const r = await pcall((c) =>
    c.PUT("/platform/v1/flags/{key}/stage", {
      params: { path: { key } },
      body: { stage: stage as (typeof STAGES)[number], reason: why === "" ? null : why },
      signal: signal(),
    }),
  );
  if (r.kind !== "ok") return failure(r).error ?? t("platform.err.generic");
  revalidatePath("/platform", "layout");
  return null;
}

export async function setFlagPilot(key: string, schoolId: string, on: boolean): Promise<string | null> {
  await requirePlatformHost();
  const id = asId(schoolId);
  if (!id || !FLAG_KEY_RE.test(key)) return getT()("platform.err.generic");
  const params = { params: { path: { key, tenant_id: id } }, signal: signal() };
  const r = await pcall((c) => (on ? c.PUT("/platform/v1/flags/{key}/pilots/{tenant_id}", params) : c.DELETE("/platform/v1/flags/{key}/pilots/{tenant_id}", params)));
  if (r.kind !== "ok") return failure(r).error ?? getT()("platform.err.generic");
  revalidatePath("/platform", "layout");
  return null;
}
