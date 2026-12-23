// Form validation for the school admin screens (zod), shared by the browser forms and the server actions.
// Same limits as the API (apps/api/app/iam.py, api_v1.py); the API stays the real check.
import { z } from "zod";
import type { Translate } from "@/lib/i18n";
import { roleKeyFromName } from "@/lib/school/permissions";

const name = (t: Translate, max: number) =>
  z.string().trim().min(1, t("sch.err.nameRequired")).max(max, t("sch.err.nameLong", { max: String(max) }));

const optional = (max: number, message: string) => z.string().trim().max(max, message);

const date = (t: Translate) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, t("sch.err.dateRequired"))
    .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), t("sch.err.dateRequired"));

export function userSchema(t: Translate) {
  return z.object({
    username: z
      .string()
      .trim()
      .min(1, t("sch.err.usernameRequired"))
      .regex(/^[A-Za-z0-9._@-]{1,64}$/, t("sch.err.usernameChars")),
    email: optional(200, t("sch.err.nameLong", { max: "200" })).refine((v) => v === "" || /^[^\s@]+@[^\s@]+$/.test(v), t("sch.err.emailInvalid")),
    phone: optional(40, t("sch.err.phoneLong")),
    role_id: z.string().optional(),
    branch_id: z.string().optional(),
  });
}

export function roleSchema(t: Translate) {
  return z.object({
    name: name(t, 100).refine((v) => roleKeyFromName(v) !== null, t("sch.err.roleName")),
  });
}

export function renameRoleSchema(t: Translate) {
  return z.object({ name: name(t, 100) });
}

export function branchSchema(t: Translate) {
  return z.object({ name: name(t, 200), address: optional(500, t("sch.err.nameLong", { max: "500" })) });
}

export function sessionSchema(t: Translate) {
  return z
    .object({ name: name(t, 100), starts_on: date(t), ends_on: date(t), is_current: z.string().optional() })
    .refine((v) => v.ends_on > v.starts_on, { path: ["ends_on"], message: t("sch.err.dateOrder") });
}
