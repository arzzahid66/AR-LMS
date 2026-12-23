"use client";

import { useMemo } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { createPlan, updatePlan } from "@/lib/platform/actions";
import { MODULE_KEYS, planSchema } from "@/lib/platform/schemas";

export type PlanView = { id: string; key: string; name: string; isActive: boolean; modules: string[]; studentsCap: number | null };

/** Create (no `plan`) or edit one plan: name, modules and the student limit. Edits do not change schools already on the plan. */
export function PlanForm({ plan }: { plan?: PlanView }) {
  const t = getT();
  const creating = !plan;
  const schema = useMemo(() => planSchema(t, creating), [t, creating]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(creating ? createPlan : updatePlan, schema);
  const v = state.values ?? {};
  const suffix = plan?.id ?? "new";
  return (
    <Card>
      <CardTitle>{creating ? t("platform.plans.new") : plan.name}</CardTitle>
      <form key={state.done ? "done" : "form"} action={formAction} onSubmit={onSubmit} noValidate className="mt-3 flex flex-col gap-3">
        {plan ? <input type="hidden" name="plan_id" value={plan.id} /> : null}
        <FormAlert message={formError} />
        {creating ? (
          <AuthInput id={`plan-${suffix}-key`} name="key" label={t("platform.plans.key")} defaultValue={v.key} error={errors.key} hint={t("platform.plans.keyHint")} autoCapitalize="none" spellCheck={false} autoComplete="off" />
        ) : (
          <p className="text-xs text-muted-foreground">{t("platform.plans.keyIs", { key: plan.key })}</p>
        )}
        <AuthInput id={`plan-${suffix}-name`} name="name" label={t("platform.plans.name")} defaultValue={v.name ?? plan?.name} error={errors.name} autoComplete="off" />
        <AuthInput
          id={`plan-${suffix}-cap`}
          name="students_cap"
          label={t("platform.plans.cap")}
          inputMode="numeric"
          defaultValue={v.students_cap ?? (plan?.studentsCap != null ? String(plan.studentsCap) : "500")}
          error={errors.students_cap}
          autoComplete="off"
        />
        <fieldset>
          <legend className="text-sm font-medium">{t("school.modules")}</legend>
          <div className="mt-1 flex flex-wrap gap-x-4">
            {MODULE_KEYS.map((m) => (
              <label key={m} className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" name={`module_${m}`} defaultChecked={plan ? plan.modules.includes(m) : false} className="size-5" id={`plan-${suffix}-${m}`} />
                {t(`module.${m}`)}
              </label>
            ))}
          </div>
        </fieldset>
        {plan ? (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" name="is_active" defaultChecked={plan.isActive} className="size-5" />
            {t("platform.plans.active")}
          </label>
        ) : null}
        <Button type="submit" variant={creating ? "default" : "outline"} className="w-full md:w-auto md:self-start" disabled={pending}>
          {creating ? t("platform.plans.create") : t("platform.saveChanges")}
        </Button>
        {state.done ? (
          <p role="status" className="text-sm text-green-900">
            {t("platform.saved")}
          </p>
        ) : null}
      </form>
    </Card>
  );
}
