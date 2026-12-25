"use client";

import { useActionState, useEffect, useMemo, useRef, type ReactNode } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { SavedNote } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { initialAuthState } from "@/lib/auth/form-state";
import { getT } from "@/lib/i18n";
import {
  createClass,
  createSection,
  createStaff,
  createStudent,
  createSubject,
  enrollStudent,
  setClassSubjects,
  setClassTeacher,
  updateStaffShift,
  updateStudent,
} from "@/lib/students/actions";
import { RELATIONS, classSchema, enrollSchema, sectionSchema, shiftSchema, staffSchema, studentEditSchema, studentSchema, subjectSchema } from "@/lib/students/schemas";

export type Option = { id: string; name: string };

function Select({ id, name, label, options, value, error, blank, hint }: { id: string; name: string; label: string; options: Option[]; value?: string; error?: string; blank?: string; hint?: string }) {
  return (
    <FormField id={id} label={label} error={error} hint={hint}>
      {/* React resets a form after its action, and a select then falls back to its first default. The key gives it the saved value as the new default. */}
      <select key={value ?? ""} name={name} defaultValue={value ?? ""} className={fieldClass} {...fieldAria(id, error)}>
        {blank !== undefined ? <option value="">{blank}</option> : null}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </FormField>
  );
}

function useResetOnDone(done: boolean | undefined) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (done) ref.current?.reset();
  }, [done]);
  return ref;
}

function Submit({ pending, label, busy }: { pending: boolean; label: string; busy: string }) {
  return (
    <Button type="submit" disabled={pending}>
      {pending ? busy : label}
    </Button>
  );
}

// ---- academics --------------------------------------------------------------------------------

export function ClassForm({ branches }: { branches: Option[] }) {
  const t = getT();
  const schema = useMemo(() => classSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(createClass, schema);
  const ref = useResetOnDone(state.done);
  const v = state.values ?? {};
  return (
    <Card>
      <form ref={ref} action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
        <CardTitle>{t("acd.setup.addClass")}</CardTitle>
        <FormAlert message={formError} />
        <AuthInput name="name" id="cl-name" label={t("acd.setup.className")} defaultValue={v.name} error={errors.name} hint={t("acd.setup.classNameHint")} autoComplete="off" />
        <div className="grid gap-3 md:grid-cols-2">
          <AuthInput name="level_order" id="cl-order" inputMode="numeric" label={t("acd.setup.order")} defaultValue={v.level_order ?? ""} error={errors.level_order} hint={t("acd.setup.orderHint")} autoComplete="off" />
          <Select id="cl-branch" name="branch_id" label={t("acd.setup.branch")} options={branches} value={v.branch_id ?? branches[0]?.id} error={errors.branch_id} />
        </div>
        <SavedNote done={state.done} />
        <Submit pending={pending} label={t("acd.setup.addClassBtn")} busy={t("sch.creating")} />
      </form>
    </Card>
  );
}

export function SectionForm({ classId, className }: { classId: string; className: string }) {
  const t = getT();
  const schema = useMemo(() => sectionSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(createSection, schema);
  const ref = useResetOnDone(state.done);
  const v = state.values ?? {};
  return (
    <form ref={ref} action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3 rounded-lg bg-muted/50 p-3" aria-label={`${t("acd.setup.addSection")} ${className}`}>
      <p className="text-sm font-medium">{t("acd.setup.addSection")}</p>
      <FormAlert message={formError} />
      <input type="hidden" name="class_id" value={classId} />
      <div className="grid gap-3 md:grid-cols-2">
        <AuthInput name="name" id={`sec-${classId}-name`} label={t("acd.setup.sectionName")} defaultValue={v.name} error={errors.name} hint={t("acd.setup.sectionHint")} autoComplete="off" />
        <AuthInput name="capacity" id={`sec-${classId}-cap`} inputMode="numeric" label={t("acd.setup.capacity")} defaultValue={v.capacity} error={errors.capacity} hint={t("acd.setup.capacityHint")} autoComplete="off" />
      </div>
      <SavedNote done={state.done} />
      <Submit pending={pending} label={t("acd.setup.addSectionBtn")} busy={t("sch.creating")} />
    </form>
  );
}

export function SubjectForm() {
  const t = getT();
  const schema = useMemo(() => subjectSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(createSubject, schema);
  const ref = useResetOnDone(state.done);
  const v = state.values ?? {};
  return (
    <form ref={ref} action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <FormAlert message={formError} />
      <div className="grid gap-3 md:grid-cols-2">
        <AuthInput name="name" id="sub-name" label={t("acd.setup.subjectName")} defaultValue={v.name} error={errors.name} autoComplete="off" />
        <AuthInput name="code" id="sub-code" label={t("acd.setup.subjectCode")} defaultValue={v.code} error={errors.code} autoComplete="off" />
      </div>
      <SavedNote done={state.done} />
      <Submit pending={pending} label={t("acd.setup.addSubjectBtn")} busy={t("sch.creating")} />
    </form>
  );
}

/** Tick the subjects this class teaches. */
export function ClassSubjectsForm({ classId, subjects, chosen }: { classId: string; subjects: Option[]; chosen: string[] }) {
  const t = getT();
  const [state, formAction, pending] = useActionState(setClassSubjects, initialAuthState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <p className="text-sm font-medium">{t("acd.setup.classSubjects")}</p>
      <FormAlert message={state.error} />
      <input type="hidden" name="class_id" value={classId} />
      <div key={state.values?.subject_ids} className="flex flex-wrap gap-2">
        {subjects.map((s) => (
          <label key={s.id} className="flex min-h-11 items-center gap-2 rounded-full border bg-background px-3 text-sm">
            <input type="checkbox" name="subject_id" value={s.id} defaultChecked={(state.values?.subject_ids?.split(",") ?? chosen).includes(s.id)} className="size-4" />
            {s.name}
          </label>
        ))}
      </div>
      <SavedNote done={state.done} />
      <Submit pending={pending} label={t("acd.setup.saveSubjects")} busy={t("sch.saving")} />
    </form>
  );
}

export function ClassTeacherForm({ sectionId, teachers, current }: { sectionId: string; teachers: Option[]; current: string | null }) {
  const t = getT();
  const [state, formAction, pending] = useActionState(setClassTeacher, initialAuthState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <FormAlert message={state.error} />
      <input type="hidden" name="section_id" value={sectionId} />
      <Select id={`ct-${sectionId}`} name="staff_id" label={t("acd.setup.classTeacher")} options={teachers} value={state.values?.staff_id ?? current ?? ""} blank={t("acd.setup.noTeacher")} />
      <SavedNote done={state.done} />
      <Submit pending={pending} label={t("acd.setup.saveTeacher")} busy={t("sch.saving")} />
    </form>
  );
}

// ---- students ---------------------------------------------------------------------------------

function GuardianFields({ n, title, values, errors, required }: { n: "g1" | "g2"; title: string; values: Record<string, string>; errors: Record<string, string>; required?: boolean }) {
  const t = getT();
  return (
    <Card className="flex flex-col gap-3">
      <CardTitle>{title}</CardTitle>
      <AuthInput name={`${n}_name`} id={`${n}-name`} label={n === "g1" ? t("acd.new.guardianName") : t("acd.new.guardianName2")} defaultValue={values[`${n}_name`]} error={errors[`${n}_name`]} autoComplete="off" required={required} aria-required={required} />
      <div className="grid gap-3 md:grid-cols-2">
        <Select id={`${n}-rel`} name={`${n}_relation`} label={t("acd.new.relation")} value={values[`${n}_relation`] ?? (n === "g1" ? "father" : "mother")} error={errors[`${n}_relation`]} options={RELATIONS.map((r) => ({ id: r, name: t(`acd.rel.${r}`) }))} />
        <AuthInput name={`${n}_phone`} id={`${n}-phone`} type="tel" inputMode="tel" label={t("acd.new.phone")} defaultValue={values[`${n}_phone`]} error={errors[`${n}_phone`]} autoComplete="off" />
      </div>
      <AuthInput name={`${n}_cnic`} id={`${n}-cnic`} inputMode="numeric" label={t("acd.new.cnic")} defaultValue={values[`${n}_cnic`]} error={errors[`${n}_cnic`]} autoComplete="off" />
    </Card>
  );
}

/** One form: student + guardians (or an existing family) + class. `family` is set when adding a sibling. */
export function NewStudentForm({ sections, family, familyNote }: { sections: Option[]; family?: { id: string }; familyNote?: ReactNode }) {
  const t = getT();
  const schema = useMemo(() => studentSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(createStudent, schema);
  const v = state.values ?? {};
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex max-w-2xl flex-col gap-4">
      <FormAlert message={formError} />
      <input type="hidden" name="family_id" value={family?.id ?? ""} />
      <Card className="flex flex-col gap-3">
        <CardTitle>{t("acd.new.student")}</CardTitle>
        <div className="grid gap-3 md:grid-cols-2">
          <AuthInput name="first_name" id="st-first" label={t("acd.new.firstName")} defaultValue={v.first_name} error={errors.first_name} autoComplete="off" />
          <AuthInput name="last_name" id="st-last" label={t("acd.new.lastName")} defaultValue={v.last_name} error={errors.last_name} autoComplete="off" />
          <Select id="st-gender" name="gender" label={t("acd.new.gender")} value={v.gender} error={errors.gender} blank={t("acd.new.notSaid")} options={[{ id: "male", name: t("acd.new.male") }, { id: "female", name: t("acd.new.female") }, { id: "other", name: t("acd.new.other") }]} />
          <AuthInput name="dob" id="st-dob" type="date" label={t("acd.new.dob")} defaultValue={v.dob} error={errors.dob} />
        </div>
        <AuthInput name="admission_no" id="st-adm" label={t("acd.new.admissionNo")} defaultValue={v.admission_no} error={errors.admission_no} hint={t("acd.new.admissionHint")} autoComplete="off" />
      </Card>
      <Card className="flex flex-col gap-3">
        <CardTitle>{t("acd.new.classTitle")}</CardTitle>
        <div className="grid gap-3 md:grid-cols-2">
          <Select id="st-section" name="section_id" label={t("acd.new.sectionPick")} value={v.section_id} error={errors.section_id} blank={t("acd.new.noSection")} options={sections} />
          <AuthInput name="roll_no" id="st-roll" inputMode="numeric" label={t("acd.new.rollNo")} defaultValue={v.roll_no} error={errors.roll_no} hint={t("acd.new.rollHint")} autoComplete="off" />
        </div>
      </Card>
      <Card className="flex flex-col gap-2">
        <CardTitle>{t("acd.new.family")}</CardTitle>
        {familyNote ?? <p className="text-sm text-muted-foreground">{t("acd.new.familyNew")}</p>}
      </Card>
      <GuardianFields n="g1" title={family ? t("acd.detail.addGuardian") : t("acd.new.guardian")} values={v} errors={errors} required={!family} />
      {family ? null : <GuardianFields n="g2" title={t("acd.new.guardian2")} values={v} errors={errors} />}
      {family ? null : (
        <Card>
          <AuthInput name="family_address" id="st-addr" label={t("acd.new.address")} defaultValue={v.family_address} error={errors.family_address} autoComplete="off" />
        </Card>
      )}
      <Submit pending={pending} label={t("acd.new.submit")} busy={t("acd.new.submitting")} />
    </form>
  );
}

export function EditStudentForm({ student }: { student: { id: string; first_name: string; last_name?: string | null; gender?: string | null; dob?: string | null; admission_no: string } }) {
  const t = getT();
  const schema = useMemo(() => studentEditSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(updateStudent, schema);
  const v = state.values ?? {};
  return (
    <Card>
      <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
        <CardTitle>{t("acd.detail.edit")}</CardTitle>
        <FormAlert message={formError} />
        <input type="hidden" name="student_id" value={student.id} />
        <div className="grid gap-3 md:grid-cols-2">
          <AuthInput name="first_name" id="ed-first" label={t("acd.new.firstName")} defaultValue={v.first_name ?? student.first_name} error={errors.first_name} autoComplete="off" />
          <AuthInput name="last_name" id="ed-last" label={t("acd.new.lastName")} defaultValue={v.last_name ?? student.last_name ?? ""} error={errors.last_name} autoComplete="off" />
          <Select id="ed-gender" name="gender" label={t("acd.new.gender")} value={v.gender ?? student.gender ?? ""} error={errors.gender} blank={t("acd.new.notSaid")} options={[{ id: "male", name: t("acd.new.male") }, { id: "female", name: t("acd.new.female") }, { id: "other", name: t("acd.new.other") }]} />
          <AuthInput name="dob" id="ed-dob" type="date" label={t("acd.new.dob")} defaultValue={v.dob ?? student.dob ?? ""} error={errors.dob} />
        </div>
        <AuthInput name="admission_no" id="ed-adm" label={t("acd.detail.admissionNo")} defaultValue={v.admission_no ?? student.admission_no} error={errors.admission_no} autoComplete="off" />
        <SavedNote done={state.done} />
        <Submit pending={pending} label={t("acd.detail.save")} busy={t("sch.saving")} />
      </form>
    </Card>
  );
}

export function EnrollForm({ studentId, sections, current }: { studentId: string; sections: Option[]; current?: { section_id: string; roll_no: number | null } | null }) {
  const t = getT();
  const schema = useMemo(() => enrollSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(enrollStudent, schema);
  const v = state.values ?? {};
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <FormAlert message={formError} />
      <input type="hidden" name="student_id" value={studentId} />
      <div className="grid gap-3 md:grid-cols-2">
        <Select id="en-section" name="section_id" label={t("acd.new.sectionPick")} value={v.section_id ?? current?.section_id} error={errors.section_id} blank={t("acd.new.noSection")} options={sections} />
        <AuthInput name="roll_no" id="en-roll" inputMode="numeric" label={t("acd.new.rollNo")} defaultValue={v.roll_no ?? ""} error={errors.roll_no} hint={t("acd.new.rollHint")} autoComplete="off" />
      </div>
      <SavedNote done={state.done} />
      <Submit pending={pending} label={t("acd.detail.enrollBtn")} busy={t("sch.saving")} />
    </form>
  );
}

// ---- staff ------------------------------------------------------------------------------------

export function NewStaffForm({ branches, users, showShift }: { branches: Option[]; users: Option[]; showShift?: boolean }) {
  const t = getT();
  const schema = useMemo(() => staffSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(createStaff, schema);
  const v = state.values ?? {};
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex max-w-xl flex-col gap-4">
      <FormAlert message={formError} />
      <Card className="flex flex-col gap-3">
        <AuthInput name="name" id="sf-name" label={t("acd.staff.name")} defaultValue={v.name} error={errors.name} autoComplete="off" />
        <div className="grid gap-3 md:grid-cols-2">
          <AuthInput name="designation" id="sf-desig" label={t("acd.staff.designation")} defaultValue={v.designation} error={errors.designation} hint={t("acd.staff.designationHint")} autoComplete="off" />
          <AuthInput name="phone" id="sf-phone" type="tel" inputMode="tel" label={t("acd.staff.phone")} defaultValue={v.phone} error={errors.phone} autoComplete="off" />
          <AuthInput name="cnic" id="sf-cnic" inputMode="numeric" label={t("acd.staff.cnic")} defaultValue={v.cnic} error={errors.cnic} autoComplete="off" />
          <AuthInput name="joined_on" id="sf-joined" type="date" label={t("acd.staff.joined")} defaultValue={v.joined_on} error={errors.joined_on} />
        </div>
        {showShift ? <ShiftInputs prefix="sf" values={v} errors={errors} /> : null}
        <Select id="sf-branch" name="branch_id" label={t("acd.setup.branch")} options={branches} value={v.branch_id ?? branches[0]?.id} error={errors.branch_id} />
        <AuthInput name="employee_no" id="sf-emp" label={t("acd.staff.employeeNo")} defaultValue={v.employee_no} error={errors.employee_no} hint={t("acd.staff.employeeHint")} autoComplete="off" />
        {users.length > 0 ? <Select id="sf-user" name="user_id" label={t("acd.staff.login")} options={users} value={v.user_id} blank={t("acd.staff.noLogin")} hint={t("acd.staff.loginHint")} /> : <input type="hidden" name="user_id" value="" />}
      </Card>
      <Submit pending={pending} label={t("acd.staff.submit")} busy={t("acd.staff.submitting")} />
    </form>
  );
}

function ShiftInputs({ prefix, values, errors }: { prefix: string; values: Record<string, string>; errors: Record<string, string> }) {
  const t = getT();
  return (
    <div className="grid grid-cols-2 gap-3">
      {(["shift_start", "shift_end"] as const).map((name) => (
        // key: React resets a form after its action; this gives the input the saved value as the new default.
        <AuthInput key={`${name}-${values[name] ?? ""}`} name={name} id={`${prefix}-${name}`} type="time" label={t(`acd.staff.${name}`)} defaultValue={values[name]} error={errors[name]} />
      ))}
    </div>
  );
}

/** Shift times of an existing staff member (used for late minutes in staff attendance). */
export function ShiftForm({ staffId, start, end }: { staffId: string; start: string; end: string }) {
  const t = getT();
  const schema = useMemo(() => shiftSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(updateStaffShift, schema);
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <FormAlert message={formError} />
      <input type="hidden" name="staff_id" value={staffId} />
      <ShiftInputs prefix={`sh-${staffId}`} values={state.values ?? { shift_start: start, shift_end: end }} errors={errors} />
      <p className="text-xs text-muted-foreground">{t("acd.staff.shiftHint")}</p>
      <SavedNote done={state.done} />
      <Submit pending={pending} label={t("acd.staff.saveShift")} busy={t("sch.saving")} />
    </form>
  );
}
