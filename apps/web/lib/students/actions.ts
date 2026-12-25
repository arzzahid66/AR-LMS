"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { components } from "@fss/api-client";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { UUID_RE, scall, type SResult } from "@/lib/school/api";
import { schoolErrorKey } from "@/lib/school/errors";
import { studentsErrorKey } from "@/lib/students/errors";
import { classSchema, enrollSchema, sectionSchema, shiftSchema, staffSchema, studentEditSchema, studentSchema, subjectSchema } from "@/lib/students/schemas";
import { isApiMode } from "@/lib/tenant";
import { writeProblemKey, writeSignal } from "@/lib/school/write";

// Server actions for classes, students and staff (API mode only). Every input is validated again with the
// same zod rules as the form; the API checks permissions, branch scope and the module flag.

const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};
const asId = (v: string) => (UUID_RE.test(v) ? v : null);
const orNull = (v: string) => (v.trim() === "" ? null : v.trim());
const num = (v: string) => (v.trim() === "" ? null : Number(v));

async function requireApiMode() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

function message(r: Exclude<SResult<unknown>, { kind: "ok" }>): string {
  const t = getT();
  if (r.kind === "unavailable") return t(writeProblemKey(r));
  if (r.kind === "not_found") return t("sch.err.notFound");
  const key = studentsErrorKey(r.detail) ?? schoolErrorKey(r.detail);
  if (key) return t(key);
  if (r.kind === "forbidden") return t("sch.err.forbidden");
  return r.detail ? t("sch.err.rejected", { detail: r.detail }) : t("sch.err.generic");
}

const failure = (r: Exclude<SResult<unknown>, { kind: "ok" }>, values?: Record<string, string>): AuthFormState => ({ error: message(r), values });

function done(): AuthFormState {
  revalidatePath("/admin", "layout");
  return { done: true };
}

const names = (fd: FormData, list: string[]) => Object.fromEntries(list.map((n) => [n, field(fd, n)]));
const generic = (): AuthFormState => ({ error: getT()("sch.err.generic") });

// ---- guardians ------------------------------------------------------------------------------

export async function unlinkGuardian(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const student_id = asId(field(fd, "student_id"));
  const guardian_id = asId(field(fd, "guardian_id"));
  if (!student_id || !guardian_id) return generic();
  const r = await scall((c) =>
    c.DELETE("/api/v1/students/{student_id}/guardians/{guardian_id}", { params: { path: { student_id, guardian_id } }, signal: writeSignal() }),
  );
  if (r.kind === "ok") return done();
  if (r.kind === "invalid" && r.detail.startsWith("a student needs a guardian")) return { error: getT()("pl.unlink.last") };
  return failure(r);
}

// ---- classes, sections, subjects --------------------------------------------------------------

export async function createClass(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const raw = names(fd, ["name", "level_order", "branch_id"]);
  const parsed = classSchema(getT()).safeParse(raw);
  const branch = asId(raw.branch_id);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  if (!branch) return generic();
  const r = await scall((c) =>
    c.POST("/api/v1/students/classes", { body: { name: parsed.data.name, level_order: num(raw.level_order) ?? 0, branch_id: branch }, signal: writeSignal() }),
  );
  return r.kind === "ok" ? done() : failure(r, raw);
}

export async function deleteClass(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(fd, "class_id"));
  if (!id) return generic();
  const r = await scall((c) => c.DELETE("/api/v1/students/classes/{class_id}", { params: { path: { class_id: id } }, signal: writeSignal() }));
  return r.kind === "ok" ? done() : failure(r);
}

export async function setClassSubjects(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(fd, "class_id"));
  if (!id) return generic();
  const subject_ids = fd.getAll("subject_id").filter((v): v is string => typeof v === "string" && UUID_RE.test(v));
  const r = await scall((c) =>
    c.PUT("/api/v1/students/classes/{class_id}/subjects", { params: { path: { class_id: id } }, body: { subject_ids }, signal: writeSignal() }),
  );
  return r.kind === "ok" ? done() : failure(r, { subject_ids: subject_ids.join(",") });
}

export async function createSection(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const raw = names(fd, ["name", "capacity", "class_id"]);
  const parsed = sectionSchema(getT()).safeParse(raw);
  const classId = asId(raw.class_id);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  if (!classId) return generic();
  const r = await scall((c) =>
    c.POST("/api/v1/students/sections", { body: { name: parsed.data.name, capacity: num(raw.capacity), class_id: classId }, signal: writeSignal() }),
  );
  return r.kind === "ok" ? done() : failure(r, raw);
}

export async function deleteSection(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(fd, "section_id"));
  if (!id) return generic();
  const r = await scall((c) => c.DELETE("/api/v1/students/sections/{section_id}", { params: { path: { section_id: id } }, signal: writeSignal() }));
  return r.kind === "ok" ? done() : failure(r);
}

export async function setClassTeacher(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(fd, "section_id"));
  const raw = field(fd, "staff_id");
  const staff = asId(raw);
  if (!id || (raw !== "" && !staff)) return generic();
  const r = await scall((c) =>
    c.PUT("/api/v1/students/sections/{section_id}/class-teacher", { params: { path: { section_id: id } }, body: { staff_id: staff }, signal: writeSignal() }),
  );
  return r.kind === "ok" ? done() : failure(r, { staff_id: raw });
}

export async function createSubject(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const raw = names(fd, ["name", "code"]);
  const parsed = subjectSchema(getT()).safeParse(raw);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const r = await scall((c) =>
    c.POST("/api/v1/students/subjects", { body: { name: parsed.data.name, code: orNull(parsed.data.code) }, signal: writeSignal() }),
  );
  return r.kind === "ok" ? done() : failure(r, raw);
}

export async function deleteSubject(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(fd, "subject_id"));
  if (!id) return generic();
  const r = await scall((c) => c.DELETE("/api/v1/students/subjects/{subject_id}", { params: { path: { subject_id: id } }, signal: writeSignal() }));
  return r.kind === "ok" ? done() : failure(r);
}

// ---- students ---------------------------------------------------------------------------------

type GuardianIn = components["schemas"]["GuardianIn"];

export async function createStudent(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const raw = names(fd, [
    "first_name", "last_name", "gender", "dob", "admission_no", "section_id", "roll_no", "family_id", "family_address",
    "g1_name", "g1_relation", "g1_phone", "g1_cnic", "g2_name", "g2_relation", "g2_phone", "g2_cnic",
  ]);
  const parsed = studentSchema(t).safeParse(raw);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const familyId = asId(v.family_id);
  const sectionId = asId(v.section_id);
  if ((v.family_id && !familyId) || (v.section_id && !sectionId)) return generic();
  const guardians: GuardianIn[] = [];
  for (const n of ["g1", "g2"] as const) {
    const name = v[`${n}_name`];
    if (!name) continue;
    const [first, ...rest] = name.split(/\s+/);
    guardians.push({
      first_name: first,
      last_name: rest.join(" ") || null,
      relation: v[`${n}_relation`],
      phone: orNull(v[`${n}_phone`]),
      cnic: orNull(v[`${n}_cnic`]),
      is_primary: n === "g1",
    });
  }
  const r = await scall((c) =>
    c.POST("/api/v1/students", {
      body: {
        first_name: v.first_name,
        last_name: orNull(v.last_name),
        gender: v.gender === "" ? null : v.gender,
        dob: orNull(v.dob),
        admission_no: orNull(v.admission_no),
        family_id: familyId,
        family_address: familyId ? null : orNull(v.family_address),
        guardians,
        section_id: sectionId,
        roll_no: sectionId ? num(v.roll_no) : null,
      },
      signal: writeSignal(),
    }),
  );
  if (r.kind !== "ok") return failure(r, raw);
  revalidatePath("/admin", "layout");
  redirect(`/admin/students/${r.data.id}`);
}

export async function updateStudent(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(fd, "student_id"));
  const raw = names(fd, ["first_name", "last_name", "gender", "dob", "admission_no"]);
  const parsed = studentEditSchema(getT()).safeParse(raw);
  if (!id) return generic();
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const r = await scall((c) =>
    c.PATCH("/api/v1/students/{student_id}", {
      params: { path: { student_id: id } },
      body: { first_name: v.first_name, last_name: v.last_name, gender: v.gender === "" ? null : v.gender, dob: orNull(v.dob), admission_no: v.admission_no },
      signal: writeSignal(),
    }),
  );
  return r.kind === "ok" ? done() : failure(r, raw);
}

export async function setStudentStatus(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(fd, "student_id"));
  const status = field(fd, "status");
  if (!id || !["active", "inactive", "alumni"].includes(status)) return generic();
  const r = await scall((c) =>
    c.PUT("/api/v1/students/{student_id}/status", { params: { path: { student_id: id } }, body: { status: status as "active" }, signal: writeSignal() }),
  );
  return r.kind === "ok" ? done() : failure(r);
}

export async function enrollStudent(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(fd, "student_id"));
  const raw = names(fd, ["section_id", "roll_no"]);
  const parsed = enrollSchema(getT()).safeParse(raw);
  if (!id) return generic();
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const section = asId(raw.section_id);
  if (!section) return generic();
  const r = await scall((c) =>
    c.PUT("/api/v1/students/{student_id}/enrollment", {
      params: { path: { student_id: id } },
      body: { section_id: section, roll_no: num(raw.roll_no) },
      signal: writeSignal(),
    }),
  );
  return r.kind === "ok" ? done() : failure(r, raw);
}

// ---- staff ------------------------------------------------------------------------------------

export async function createStaff(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const raw = names(fd, ["name", "designation", "phone", "cnic", "joined_on", "employee_no", "branch_id", "user_id", "shift_start", "shift_end"]);
  const parsed = staffSchema(getT()).safeParse(raw);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const branch = asId(v.branch_id);
  const user = asId(v.user_id);
  if (!branch || (v.user_id && !user)) return generic();
  const r = await scall((c) =>
    c.POST("/api/v1/students/staff", {
      body: {
        name: v.name,
        branch_id: branch,
        designation: orNull(v.designation),
        phone: orNull(v.phone),
        cnic: orNull(v.cnic),
        joined_on: orNull(v.joined_on),
        employee_no: orNull(v.employee_no),
        user_id: user,
        shift_start: orNull(v.shift_start),
        shift_end: orNull(v.shift_end),
      },
      signal: writeSignal(),
    }),
  );
  if (r.kind !== "ok") return failure(r, raw);
  revalidatePath("/admin", "layout");
  redirect("/admin/staff");
}

/** Shift start and end of an existing staff member; an empty box clears it. */
export async function updateStaffShift(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(fd, "staff_id"));
  const raw = names(fd, ["shift_start", "shift_end"]);
  const parsed = shiftSchema(getT()).safeParse(raw);
  if (!id) return generic();
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const r = await scall((c) =>
    c.PATCH("/api/v1/students/staff/{staff_id}", {
      params: { path: { staff_id: id } },
      body: { shift_start: orNull(parsed.data.shift_start), shift_end: orNull(parsed.data.shift_end) },
      signal: writeSignal(),
    }),
  );
  return r.kind === "ok" ? done() : failure(r, raw);
}

export async function setStaffStatus(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(fd, "staff_id"));
  const status = field(fd, "status");
  if (!id || (status !== "active" && status !== "inactive")) return generic();
  const r = await scall((c) =>
    c.PATCH("/api/v1/students/staff/{staff_id}", { params: { path: { staff_id: id } }, body: { status }, signal: writeSignal() }),
  );
  return r.kind === "ok" ? done() : failure(r);
}
