// Validation for the Super Admin forms (zod). Same rules as the platform API (apps/api/app/platform/*.py);
// the API stays the real check. Used by the browser forms and again by the server actions.
import { z } from "zod";
import type { Translate } from "@/lib/i18n";

export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const USERNAME_RE = /^[A-Za-z0-9._@-]{1,64}$/;
export const PLAN_KEY_RE = /^[a-z][a-z0-9_-]{1,39}$/;
export const FLAG_KEY_RE = /^[a-z][a-z0-9_]*$/;
export const MODULE_KEYS = ["students", "attendance", "fees", "announcements"] as const;
export const REASON_MIN = 3;
export const REASON_MAX = 500;
export const TOTP_RE = /^\d{6}$/;

export const loginSchema = (t: Translate) =>
  z.object({
    email: z.string().trim().min(3, t("platform.err.emailRequired")).max(254, t("platform.err.emailRequired")),
    password: z.string().min(1, t("auth.err.passwordRequired")).max(128, t("auth.err.invalidLogin")),
  });

export const totpSchema = (t: Translate) =>
  z.object({ code: z.string().trim().regex(TOTP_RE, t("platform.err.code")) });

export const reasonSchema = (t: Translate) =>
  z.object({
    reason: z
      .string()
      .trim()
      .min(REASON_MIN, t("platform.err.reason", { min: String(REASON_MIN) }))
      .max(REASON_MAX, t("platform.err.reasonLong", { max: String(REASON_MAX) })),
  });

const optionalText = (max: number, message: string) =>
  z.string().trim().max(max, message).transform((v) => (v === "" ? undefined : v)).optional();

export const createSchoolSchema = (t: Translate) =>
  z.object({
    slug: z.string().trim().min(1, t("platform.err.slug")).max(63, t("platform.err.slug")).regex(SLUG_RE, t("platform.err.slug")),
    host: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => v === "" || HOST_RE.test(v), t("platform.err.host"))
      .transform((v) => (v === "" ? undefined : v))
      .optional(),
    name: z.string().trim().min(1, t("platform.err.name")).max(200, t("platform.err.name")),
    short_name: optionalText(60, t("platform.err.shortName")),
    primary_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    primary_foreground_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    status: z.enum(["trial", "active"]),
    plan_id: z.string().trim().transform((v) => (v === "" ? undefined : v)).optional(),
    admin_username: z.string().trim().regex(USERNAME_RE, t("platform.err.username")),
    admin_email: optionalText(254, t("platform.err.email")),
  });

export const brandingSchema = (t: Translate) =>
  z.object({
    name: z.string().trim().min(1, t("platform.err.name")).max(200, t("platform.err.name")),
    short_name: z.string().trim().min(1, t("platform.err.shortName")).max(60, t("platform.err.shortName")),
    primary_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    primary_foreground_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    logo_url: z.string().trim().max(500, t("platform.err.logo")),
    show_powered_by: z.string().optional(), // checkbox: "on" or missing
  });

export const planSchema = (t: Translate, creating: boolean) =>
  z.object({
    key: creating ? z.string().trim().regex(PLAN_KEY_RE, t("platform.err.planKey")) : z.string().optional(),
    name: z.string().trim().min(1, t("platform.err.name")).max(100, t("platform.err.planName")),
    students_cap: z
      .string()
      .trim()
      .regex(/^\d{1,7}$/, t("platform.err.cap")),
  });

export const flagSchema = (t: Translate) =>
  z.object({
    key: z.string().trim().min(1, t("platform.err.flagKey")).max(60, t("platform.err.flagKey")).regex(FLAG_KEY_RE, t("platform.err.flagKey")),
    description: z.string().trim().max(300, t("platform.err.description")),
  });
