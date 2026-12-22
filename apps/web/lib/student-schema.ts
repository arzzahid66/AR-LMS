// Validation for the 4-step student registration (zod). Messages come from i18n.
// Planned: the API applies the same rules (and is the real check for a duplicate admission no.).
import { z } from "zod";
import type { Translate } from "@/lib/i18n";

const NAME_MAX = 50;
const name = (t: Translate) =>
  z.string().trim().min(1, t("reg.err.required")).max(NAME_MAX, t("reg.err.nameLong", { max: String(NAME_MAX) }));
// Dashes are optional (the iOS number pad has no "-" key); the value is saved as 35202-1234567-1.
const CNIC = /^(\d{5})-?(\d{7})-?(\d)$/;
export const normaliseCnic = (v: string) => v.replace(CNIC, "$1-$2-$3");
const optionalCnic = (message: string) =>
  z
    .string()
    .trim()
    .refine((v) => v === "" || CNIC.test(v), message)
    .transform((v) => (v === "" ? "" : normaliseCnic(v)));

/** Same year/month/day `years` before `today` (yyyy-mm-dd strings compare correctly as text). */
const yearsBefore = (today: string, years: number) => `${Number(today.slice(0, 4)) - years}${today.slice(4)}`;

export function studentStep(t: Translate, today: string) {
  return z.object({
    first_name: name(t),
    last_name: name(t),
    dob: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, t("reg.err.dob"))
      .refine((d) => d >= yearsBefore(today, 25) && d <= yearsBefore(today, 2), t("reg.err.age")),
    gender: z.enum(["male", "female"], { error: t("reg.err.gender") }),
    form_b_no: optionalCnic(t("reg.err.formB")),
  });
}

export function existingFamilyStep(t: Translate) {
  return z.object({ family_id: z.string().min(1, t("reg.err.family")) });
}

export function newFamilyStep(t: Translate) {
  return z.object({
    guardian_first_name: name(t),
    guardian_last_name: name(t),
    relation: z.enum(["father", "mother", "guardian"], { error: t("reg.err.relation") }),
    phone: z.string().trim().regex(/^03\d{2}-?\d{7}$/, t("reg.err.phone")),
    cnic: optionalCnic(t("reg.err.cnic")),
    address: z.string().trim().max(200, t("reg.err.addressLong")),
  });
}

/** `taken` = admission numbers already used in this school (lower case). Other schools are never checked. */
export function classStep(t: Translate, taken: Set<string>) {
  return z.object({
    section_id: z.string().min(1, t("reg.err.section")),
    admission_no: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{1,20}$/, t("reg.err.admissionFormat"))
      .refine((v) => !taken.has(v.toLowerCase()), t("reg.err.admissionTaken")),
  });
}

export type StudentStep = z.infer<ReturnType<typeof studentStep>>;
export type ExistingFamilyStep = z.infer<ReturnType<typeof existingFamilyStep>>;
export type NewFamilyStep = z.infer<ReturnType<typeof newFamilyStep>>;
export type ClassStep = z.infer<ReturnType<typeof classStep>>;
