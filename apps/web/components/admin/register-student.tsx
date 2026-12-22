"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { BackLink } from "@/components/admin/student-detail";
import { useSchoolStore } from "@/components/admin/school-store";
import { PrototypeNote } from "@/components/platform/prototype-note";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { fullName, guardiansOf, sectionLabel } from "@/lib/school";
import {
  classStep,
  existingFamilyStep,
  newFamilyStep,
  studentStep,
  type ClassStep,
  type ExistingFamilyStep,
  type NewFamilyStep,
  type StudentStep,
} from "@/lib/student-schema";
import type { Family, Guardian, SchoolData, Student } from "@/mocks/school-types";

type FamilyChoice = ({ mode: "existing" } & ExistingFamilyStep) | ({ mode: "new" } & NewFamilyStep);
const STEP_KEYS = ["reg.step1", "reg.step2", "reg.step3", "reg.step4"] as const;

/** 4-step registration. Each step is its own small form; values are kept here until "Save". */
export function RegisterStudent() {
  const t = getT();
  const { data, addStudent, newId } = useSchoolStore();
  const [step, setStep] = useState(0);
  const [student, setStudent] = useState<StudentStep>();
  const [family, setFamily] = useState<FamilyChoice>();
  const [placement, setPlacement] = useState<ClassStep>();
  const [savedId, setSavedId] = useState<string>();

  const restart = () => {
    setStep(0);
    setStudent(undefined);
    setFamily(undefined);
    setPlacement(undefined);
    setSavedId(undefined);
  };

  if (savedId) {
    return (
      <div className="flex flex-col gap-4">
        <Card role="status">
          <CardTitle>{t("reg.saved")}</CardTitle>
          <p className="mt-1 text-sm">{t("reg.savedBody", { name: student ? fullName(student) : "" })}</p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <Link href={`/admin/students/${savedId}`} className={buttonVariants()}>
              {t("reg.openProfile")}
            </Link>
            <Button variant="outline" onClick={restart}>
              {t("reg.another")}
            </Button>
          </div>
        </Card>
        <PrototypeNote />
      </div>
    );
  }

  const save = () => {
    if (!student || !family || !placement) return;
    let familyId: string;
    let newFamily: Family | undefined;
    let guardian: Guardian | undefined;
    if (family.mode === "existing") {
      familyId = family.family_id;
    } else {
      familyId = newId("fam");
      newFamily = { id: familyId, family_no: nextFamilyNo(data), primary_phone: family.phone, address: family.address };
      guardian = {
        id: newId("grd"),
        family_id: familyId,
        first_name: family.guardian_first_name,
        last_name: family.guardian_last_name,
        phone: family.phone,
        cnic: family.cnic || null,
        relation: family.relation,
      };
    }
    const row: Student = {
      id: newId("stu"),
      admission_no: placement.admission_no,
      family_id: familyId,
      first_name: student.first_name,
      last_name: student.last_name,
      dob: student.dob,
      gender: student.gender,
      form_b_no: student.form_b_no || null,
      status: "active",
      admitted_on: data.today,
      section_id: placement.section_id,
    };
    addStudent({ student: row, family: newFamily, guardian });
    setSavedId(row.id);
  };

  // Possible duplicate: same name + date of birth in this school only. A warning, not a block.
  const duplicate = student
    ? data.students.find(
        (s) => fullName(s).toLowerCase() === fullName(student).toLowerCase() && s.dob === student.dob,
      )
    : undefined;

  return (
    <div className="flex flex-col gap-4">
      <BackLink href="/admin/students" label={t("students.back")} />
      <div>
        <h1 className="text-xl font-semibold">{t("students.register")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("reg.stepOf", { step: String(step + 1), total: "4", name: t(STEP_KEYS[step]) })}
        </p>
        <ol className="mt-2 grid grid-cols-4 gap-1" aria-hidden="true">
          {STEP_KEYS.map((k, i) => (
            <li key={k} className={`h-1.5 rounded-full ${i <= step ? "bg-primary" : "bg-muted"}`} />
          ))}
        </ol>
      </div>

      {duplicate && step > 0 ? (
        <p role="status" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
          {t("reg.duplicate", { name: fullName(duplicate), no: duplicate.admission_no, cls: sectionLabel(data, duplicate.section_id) })}
        </p>
      ) : null}

      <Card>
        {step === 0 ? (
          <StudentForm
            defaults={student}
            today={data.today}
            onNext={(v) => {
              setStudent(v);
              setStep(1);
            }}
          />
        ) : null}
        {step === 1 ? (
          <FamilyForm
            data={data}
            defaults={family}
            onBack={() => setStep(0)}
            onNext={(v) => {
              setFamily(v);
              setStep(2);
            }}
          />
        ) : null}
        {step === 2 ? (
          <ClassForm
            data={data}
            defaults={placement}
            onBack={() => setStep(1)}
            onNext={(v) => {
              setPlacement(v);
              setStep(3);
            }}
          />
        ) : null}
        {step === 3 && student && family && placement ? (
          <Review data={data} student={student} family={family} placement={placement} onBack={() => setStep(2)} onSave={save} />
        ) : null}
      </Card>
      <PrototypeNote />
    </div>
  );
}

function nextFamilyNo(data: SchoolData): string {
  const max = Math.max(0, ...data.families.map((f) => Number(f.family_no.replace(/\D/g, "")) || 0));
  return `F-${String(max + 1).padStart(3, "0")}`;
}

function nextAdmissionNo(data: SchoolData): string {
  const max = Math.max(0, ...data.students.map((s) => Number(s.admission_no) || 0));
  return String(max + 1);
}

function StepButtons({ onBack, next }: { onBack?: () => void; next: string }) {
  const t = getT();
  return (
    <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
      {onBack ? (
        <Button type="button" variant="outline" onClick={onBack}>
          {t("common.back")}
        </Button>
      ) : (
        <span />
      )}
      <Button type="submit">{next}</Button>
    </div>
  );
}

function StudentForm({ defaults, today, onNext }: { defaults?: StudentStep; today: string; onNext: (v: StudentStep) => void }) {
  const t = getT();
  const schema = studentStep(t, today);
  const { register, handleSubmit, formState: { errors } } = useForm({
    resolver: zodResolver(schema),
    defaultValues: defaults ?? { first_name: "", last_name: "", dob: "", form_b_no: "" },
  });
  return (
    <form onSubmit={handleSubmit(onNext)} noValidate className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="first_name" label={t("reg.firstName")} error={errors.first_name?.message}>
          <input {...register("first_name")} {...fieldAria("first_name", errors.first_name?.message)} autoComplete="off" className={fieldClass} />
        </FormField>
        <FormField id="last_name" label={t("reg.lastName")} error={errors.last_name?.message}>
          <input {...register("last_name")} {...fieldAria("last_name", errors.last_name?.message)} autoComplete="off" className={fieldClass} />
        </FormField>
        <FormField id="dob" label={t("student.dob")} error={errors.dob?.message}>
          <input type="date" {...register("dob")} {...fieldAria("dob", errors.dob?.message)} max={today} className={fieldClass} />
        </FormField>
        <FormField id="form_b_no" label={t("reg.formBOptional")} error={errors.form_b_no?.message} hint={t("reg.formatCnic")}>
          <input {...register("form_b_no")} {...fieldAria("form_b_no", errors.form_b_no?.message)} inputMode="numeric" className={fieldClass} />
        </FormField>
      </div>
      <RadioGroup legend={t("student.gender")} error={errors.gender?.message} name="gender">
        {(["male", "female"] as const).map((g) => (
          <Radio key={g} label={t(`gender.${g}`)}>
            <input type="radio" value={g} {...register("gender")} aria-describedby={errors.gender ? "gender-error" : undefined} className="size-5" />
          </Radio>
        ))}
      </RadioGroup>
      <StepButtons next={t("common.next")} />
    </form>
  );
}

function RadioGroup({ legend, error, name, children }: { legend: string; error?: string; name: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend className="text-sm font-medium">{legend}</legend>
      <div className="mt-1 flex flex-wrap gap-2">{children}</div>
      {error ? (
        <p id={`${name}-error`} className="mt-1 text-sm text-danger-foreground">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function Radio({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm has-[:checked]:border-primary has-[:checked]:font-medium">
      {children}
      {label}
    </label>
  );
}

function FamilyForm({
  data,
  defaults,
  onBack,
  onNext,
}: {
  data: SchoolData;
  defaults?: FamilyChoice;
  onBack: () => void;
  onNext: (v: FamilyChoice) => void;
}) {
  const t = getT();
  const [mode, setMode] = useState<FamilyChoice["mode"]>(defaults?.mode ?? "existing");
  return (
    <div className="flex flex-col gap-4">
      <RadioGroup legend={t("reg.familyMode")} name="mode">
        {(["existing", "new"] as const).map((m) => (
          <Radio key={m} label={t(`reg.family.${m}`)}>
            <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="size-5" />
          </Radio>
        ))}
      </RadioGroup>
      {mode === "existing" ? (
        <ExistingFamilyForm data={data} defaults={defaults?.mode === "existing" ? defaults : undefined} onBack={onBack} onNext={(v) => onNext({ mode: "existing", ...v })} />
      ) : (
        <NewFamilyForm defaults={defaults?.mode === "new" ? defaults : undefined} onBack={onBack} onNext={(v) => onNext({ mode: "new", ...v })} />
      )}
    </div>
  );
}

function ExistingFamilyForm({ data, defaults, onBack, onNext }: { data: SchoolData; defaults?: ExistingFamilyStep; onBack: () => void; onNext: (v: ExistingFamilyStep) => void }) {
  const t = getT();
  const schema = existingFamilyStep(t);
  const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(schema), defaultValues: defaults ?? { family_id: "" } });
  return (
    <form onSubmit={handleSubmit(onNext)} noValidate className="flex flex-col gap-4">
      {/* Only this school's families are listed. */}
      <FormField id="family_id" label={t("reg.chooseFamily")} error={errors.family_id?.message}>
        <select {...register("family_id")} {...fieldAria("family_id", errors.family_id?.message)} className={fieldClass}>
          <option value="">{t("reg.chooseFamilyPlaceholder")}</option>
          {data.families.map((f) => {
            const g = guardiansOf(data, f.id)[0];
            return (
              <option key={f.id} value={f.id}>
                {f.family_no} · {g ? fullName(g) : ""} · {f.primary_phone}
              </option>
            );
          })}
        </select>
      </FormField>
      <StepButtons onBack={onBack} next={t("common.next")} />
    </form>
  );
}

function NewFamilyForm({ defaults, onBack, onNext }: { defaults?: NewFamilyStep; onBack: () => void; onNext: (v: NewFamilyStep) => void }) {
  const t = getT();
  const schema = newFamilyStep(t);
  const { register, handleSubmit, formState: { errors } } = useForm({
    resolver: zodResolver(schema),
    defaultValues: defaults ?? { guardian_first_name: "", guardian_last_name: "", phone: "", cnic: "", address: "" },
  });
  return (
    <form onSubmit={handleSubmit(onNext)} noValidate className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="guardian_first_name" label={t("reg.guardianFirstName")} error={errors.guardian_first_name?.message}>
          <input {...register("guardian_first_name")} {...fieldAria("guardian_first_name", errors.guardian_first_name?.message)} className={fieldClass} />
        </FormField>
        <FormField id="guardian_last_name" label={t("reg.lastName")} error={errors.guardian_last_name?.message}>
          <input {...register("guardian_last_name")} {...fieldAria("guardian_last_name", errors.guardian_last_name?.message)} className={fieldClass} />
        </FormField>
        <FormField id="phone" label={t("reg.phone")} error={errors.phone?.message} hint={t("reg.formatPhone")}>
          <input type="tel" {...register("phone")} {...fieldAria("phone", errors.phone?.message)} inputMode="tel" className={fieldClass} />
        </FormField>
        <FormField id="cnic" label={t("reg.cnicOptional")} error={errors.cnic?.message} hint={t("reg.formatCnic")}>
          <input {...register("cnic")} {...fieldAria("cnic", errors.cnic?.message)} inputMode="numeric" className={fieldClass} />
        </FormField>
      </div>
      <RadioGroup legend={t("reg.relation")} error={errors.relation?.message} name="relation">
        {(["father", "mother", "guardian"] as const).map((r) => (
          <Radio key={r} label={t(`relation.${r}`)}>
            <input type="radio" value={r} {...register("relation")} aria-describedby={errors.relation ? "relation-error" : undefined} className="size-5" />
          </Radio>
        ))}
      </RadioGroup>
      <FormField id="address" label={t("reg.addressOptional")} error={errors.address?.message}>
        <input {...register("address")} {...fieldAria("address", errors.address?.message)} className={fieldClass} />
      </FormField>
      <StepButtons onBack={onBack} next={t("common.next")} />
    </form>
  );
}

function ClassForm({ data, defaults, onBack, onNext }: { data: SchoolData; defaults?: ClassStep; onBack: () => void; onNext: (v: ClassStep) => void }) {
  const t = getT();
  // Duplicate check is within this school only (unique(tenant_id, admission_no)).
  const schema = classStep(t, new Set(data.students.map((s) => s.admission_no.toLowerCase())));
  const { register, handleSubmit, formState: { errors } } = useForm({
    resolver: zodResolver(schema),
    defaultValues: defaults ?? { section_id: "", admission_no: nextAdmissionNo(data) },
  });
  return (
    <form onSubmit={handleSubmit(onNext)} noValidate className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="section_id" label={t("students.classSection")} error={errors.section_id?.message}>
          <select {...register("section_id")} {...fieldAria("section_id", errors.section_id?.message)} className={fieldClass}>
            <option value="">{t("reg.chooseSection")}</option>
            {data.sections.map((s) => (
              <option key={s.id} value={s.id}>
                {sectionLabel(data, s.id)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id="admission_no" label={t("students.col.admissionNo")} error={errors.admission_no?.message} hint={t("reg.admissionHint")}>
          <input {...register("admission_no")} {...fieldAria("admission_no", errors.admission_no?.message)} className={fieldClass} />
        </FormField>
      </div>
      <StepButtons onBack={onBack} next={t("common.next")} />
    </form>
  );
}

function Review({
  data,
  student,
  family,
  placement,
  onBack,
  onSave,
}: {
  data: SchoolData;
  student: StudentStep;
  family: FamilyChoice;
  placement: ClassStep;
  onBack: () => void;
  onSave: () => void;
}) {
  const t = getT();
  const existing = family.mode === "existing" ? data.families.find((f) => f.id === family.family_id) : undefined;
  const guardian = existing ? guardiansOf(data, existing.id)[0] : undefined;
  const rows: [string, string][] = [
    [t("reg.name"), fullName(student)],
    [t("student.dob"), formatDate(student.dob)],
    [t("student.gender"), t(`gender.${student.gender}`)],
    [t("student.formB"), student.form_b_no || t("common.none")],
    family.mode === "existing"
      ? [t("reg.familyLabel"), `${existing?.family_no ?? ""} · ${guardian ? fullName(guardian) : ""}`]
      : [t("reg.guardian"), `${family.guardian_first_name} ${family.guardian_last_name} (${t(`relation.${family.relation}`)}) · ${family.phone}`],
    [t("students.col.classSection"), sectionLabel(data, placement.section_id)],
    [t("students.col.admissionNo"), placement.admission_no],
  ];
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <Button type="button" variant="outline" onClick={onBack}>
          {t("common.back")}
        </Button>
        <Button type="button" onClick={onSave}>
          {t("reg.save")}
        </Button>
      </div>
    </div>
  );
}
