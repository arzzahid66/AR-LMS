// Form validation for classes, students and staff (zod), shared by the browser forms and the server actions.
// Limits match apps/api/app/modules/students; the API stays the real check.
import { z } from "zod";
import type { Translate } from "@/lib/i18n";

const text = (t: Translate, max: number, required?: string) => {
  const base = z
    .string()
    .trim()
    .max(max, t("acd.err.tooLong", { max: String(max) }));
  return required ? base.min(1, required) : base;
};

const phone = (t: Translate) =>
  z
    .string()
    .trim()
    .refine(
      (v) => v === "" || /^[0-9+\-\s()]{7,30}$/.test(v),
      t("acd.err.phone"),
    );
const cnic = (t: Translate) =>
  z
    .string()
    .trim()
    .refine((v) => v === "" || /^\d{5}-?\d{7}-?\d$/.test(v), t("acd.err.cnic"));
const date = (t: Translate) =>
  z
    .string()
    .trim()
    .refine(
      (v) =>
        v === "" ||
        (/^\d{4}-\d{2}-\d{2}$/.test(v) &&
          new Date(`${v}T00:00:00Z`).toISOString().startsWith(v)),
      t("acd.err.date"),
    );
const wholeNumber = (min: number, max: number, message: string) =>
  z
    .string()
    .trim()
    .refine(
      (v) =>
        v === "" ||
        (/^\d{1,5}$/.test(v) && Number(v) >= min && Number(v) <= max),
      message,
    );

export const RELATIONS = ["father", "mother", "guardian", "other"] as const;

// Fields the page does not show (a sibling form has no second guardian) count as empty.
const GUARDIAN_DEFAULTS = {
  g2_name: "",
  g2_relation: "",
  g2_phone: "",
  g2_cnic: "",
  family_address: "",
};

export function studentSchema(t: Translate) {
  return z.preprocess(
    (raw) => ({ ...GUARDIAN_DEFAULTS, ...(raw as object) }),
    z
      .object({
        first_name: text(t, 100, t("acd.err.firstName")),
        last_name: text(t, 100),
        gender: z.enum(["", "male", "female", "other"]),
        dob: date(t),
        admission_no: text(t, 40),
        section_id: z.string(),
        roll_no: wholeNumber(1, 9999, t("acd.err.rollNo")),
        family_id: z.string(),
        family_address: text(t, 500),
        g1_name: text(t, 100),
        g1_relation: z.string(),
        g1_phone: phone(t),
        g1_cnic: cnic(t),
        g2_name: text(t, 100),
        g2_relation: z.string(),
        g2_phone: phone(t),
        g2_cnic: cnic(t),
      })
      .superRefine((v, ctx) => {
        // A new family needs a first guardian; a sibling uses the family's guardians.
        if (v.family_id === "" && v.g1_name === "")
          ctx.addIssue({
            code: "custom",
            path: ["g1_name"],
            message: t("acd.err.guardianNeeded"),
          });
        if (v.g1_name !== "" && v.g1_relation === "")
          ctx.addIssue({
            code: "custom",
            path: ["g1_relation"],
            message: t("acd.err.relation"),
          });
        if (v.g2_name !== "" && v.g2_relation === "")
          ctx.addIssue({
            code: "custom",
            path: ["g2_relation"],
            message: t("acd.err.relation"),
          });
      }),
  );
}

export function studentEditSchema(t: Translate) {
  return z.object({
    first_name: text(t, 100, t("acd.err.firstName")),
    last_name: text(t, 100),
    gender: z.enum(["", "male", "female", "other"]),
    dob: date(t),
    admission_no: text(t, 40, t("acd.err.firstName")),
  });
}

export function enrollSchema(t: Translate) {
  return z.object({
    section_id: z.string().min(1, t("acd.err.class")),
    roll_no: wholeNumber(1, 9999, t("acd.err.rollNo")),
  });
}

export function classSchema(t: Translate) {
  return z.object({
    name: text(t, 100, t("acd.err.className")),
    level_order: wholeNumber(0, 100, t("acd.err.order")),
    branch_id: z.string().min(1, t("acd.err.branch")),
  });
}

export function sectionSchema(t: Translate) {
  return z.object({
    name: text(t, 50, t("acd.err.sectionName")),
    capacity: wholeNumber(1, 500, t("acd.err.capacity")),
    class_id: z.string().min(1, t("acd.err.class")),
  });
}

export function subjectSchema(t: Translate) {
  return z.object({
    name: text(t, 100, t("acd.err.subjectName")),
    code: text(t, 20),
  });
}

export function staffSchema(t: Translate) {
  return z.object({
    name: text(t, 200, t("acd.err.staffName")),
    designation: text(t, 100),
    phone: phone(t),
    cnic: cnic(t),
    joined_on: date(t),
    employee_no: text(t, 40),
    branch_id: z.string().min(1, t("acd.err.branch")),
    user_id: z.string(),
    ...shiftFields,
  }).superRefine(shiftOrder(t));
}

// Absent when the form hides them (attendance module off).
const shiftFields = { shift_start: z.string().default(""), shift_end: z.string().default("") };
const shiftOrder = (t: Translate) => (v: { shift_start: string; shift_end: string }, ctx: z.RefinementCtx) => {
  for (const name of ["shift_start", "shift_end"] as const) {
    if (v[name] !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v[name])) ctx.addIssue({ code: "custom", path: [name], message: t("acd.err.time") });
  }
  if (v.shift_start && v.shift_end && v.shift_end <= v.shift_start) ctx.addIssue({ code: "custom", path: ["shift_end"], message: t("acd.err.shiftOrder") });
};

export function shiftSchema(t: Translate) {
  return z.object(shiftFields).superRefine(shiftOrder(t));
}
