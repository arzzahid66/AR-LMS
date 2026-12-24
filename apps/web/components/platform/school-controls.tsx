"use client";

import { useMemo, useState, useTransition } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { getT } from "@/lib/i18n";
import { assignPlan, reactivateSchool, setSchoolModule, suspendSchool, updateBranding } from "@/lib/platform/actions";
import { brandingSchema, reasonSchema } from "@/lib/platform/schemas";
import { z } from "zod";

/** Suspend (active/trial school) or reactivate (suspended school); a reason is required and goes to the audit log. */
export function StatusForm({ schoolId, suspended }: { schoolId: string; suspended: boolean }) {
  const t = getT();
  const schema = useMemo(() => reasonSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(suspended ? reactivateSchool : suspendSchool, schema);
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="school_id" value={schoolId} />
      <FormAlert message={formError} />
      <FormField id="status-reason" label={t("platform.reasonLabel")} hint={t("platform.reasonHint")} error={errors.reason}>
        <textarea name="reason" rows={2} maxLength={500} defaultValue={state.values?.reason} className={fieldClass} {...fieldAria("status-reason", errors.reason)} />
      </FormField>
      <Button type="submit" variant={suspended ? "default" : "outline"} className="w-full md:w-auto md:self-start" disabled={pending}>
        {suspended ? t("school.reactivate") : t("school.suspend")}
      </Button>
    </form>
  );
}

export function PlanForm({ schoolId, plans, currentPlanId }: { schoolId: string; plans: { id: string; name: string }[]; currentPlanId?: string }) {
  const t = getT();
  const schema = useMemo(() => z.object({ plan_id: z.string().min(1, t("platform.err.pickPlan")) }), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(assignPlan, schema);
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="mt-3 flex flex-col gap-3">
      <input type="hidden" name="school_id" value={schoolId} />
      <FormAlert message={formError} />
      <FormField id="plan-id" label={t("platform.plan")} error={errors.plan_id} hint={t("platform.planHint")}>
        <select key={currentPlanId ?? ""} name="plan_id" defaultValue={currentPlanId ?? ""} className={fieldClass} {...fieldAria("plan-id", errors.plan_id)}>
          <option value="">{t("platform.pickPlan")}</option>
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </FormField>
      <Button type="submit" variant="outline" className="w-full md:w-auto md:self-start" disabled={pending}>
        {t("platform.assignPlan")}
      </Button>
      {state.done ? (
        <p role="status" className="text-sm text-green-900">
          {t("platform.saved")}
        </p>
      ) : null}
    </form>
  );
}

/** On/off per module for this school (an override on top of the plan). Saved on each switch. */
export function ModuleSwitches({ schoolId, modules }: { schoolId: string; modules: { key: string; label: string; enabled: boolean }[] }) {
  const t = getT();
  const [on, setOn] = useState(() => Object.fromEntries(modules.map((m) => [m.key, m.enabled])));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const toggle = (key: string, next: boolean) => {
    setError(null);
    setOn((prev) => ({ ...prev, [key]: next }));
    start(async () => {
      const err = await setSchoolModule(schoolId, key, next);
      if (err) {
        setError(err);
        setOn((prev) => ({ ...prev, [key]: !next }));
      }
    });
  };
  return (
    <div aria-busy={pending}>
      {error ? (
        <p role="alert" className="mt-2 rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
          {error}
        </p>
      ) : null}
      <ul className="mt-3 divide-y">
        {modules.map((m) => (
          <li key={m.key} className="flex items-center gap-3 py-2">
            <p className="min-w-0 flex-1 font-medium">{m.label}</p>
            <Switch checked={on[m.key]} onCheckedChange={(next) => toggle(m.key, next)} label={m.label} stateLabel={on[m.key] ? t("school.on") : t("school.off")} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BrandingForm({
  schoolId,
  initial,
}: {
  schoolId: string;
  initial: { name: string; short_name: string; primary_color: string; primary_foreground_color: string; logo_url: string; show_powered_by: boolean };
}) {
  const t = getT();
  const schema = useMemo(() => brandingSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(updateBranding, schema);
  const v = { ...initial, ...state.values };
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="mt-3 flex flex-col gap-3">
      <input type="hidden" name="school_id" value={schoolId} />
      <FormAlert message={formError} />
      <AuthInput name="name" label={t("platform.form.name")} defaultValue={v.name} error={errors.name} />
      <AuthInput name="short_name" label={t("platform.form.shortName")} defaultValue={v.short_name} error={errors.short_name} />
      <div className="grid grid-cols-2 gap-3">
        <AuthInput name="primary_color" label={t("platform.form.color")} defaultValue={v.primary_color} error={errors.primary_color} hint="#1d4ed8" />
        <AuthInput name="primary_foreground_color" label={t("platform.form.textColor")} defaultValue={v.primary_foreground_color} error={errors.primary_foreground_color} hint="#ffffff" />
      </div>
      <AuthInput name="logo_url" label={t("platform.form.logo")} defaultValue={v.logo_url} error={errors.logo_url} hint={t("platform.form.logoHint")} inputMode="url" />
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" name="show_powered_by" defaultChecked={initial.show_powered_by} className="size-5" />
        {t("platform.form.poweredBy")}
      </label>
      <Button type="submit" variant="outline" className="w-full md:w-auto md:self-start" disabled={pending}>
        {t("platform.saveBranding")}
      </Button>
      {state.done ? (
        <p role="status" className="text-sm text-green-900">
          {t("platform.saved")}
        </p>
      ) : null}
    </form>
  );
}
