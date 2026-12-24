"use client";

import { useActionState, useId } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { SavedNote } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { fieldAria, FormField } from "@/components/ui/form-field";
import { initialAuthState } from "@/lib/auth/form-state";
import { saveDiscountLimit } from "@/lib/fee-desk/discount-actions";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";

export function DiscountLimitForm({ limit }: { limit: number }) {
  const t = getT();
  const id = useId();
  const [state, formAction, pending] = useActionState(keepOnFailure(saveDiscountLimit, "fd.err.noAnswer"), initialAuthState);
  const error = state.fields?.limit_pct;
  const value = state.values?.limit_pct ?? String(limit);
  return (
    <form action={formAction} noValidate className="flex flex-col gap-3">
      <FormField id={id} label={t("fd.disc.limitLabel")} error={error}>
        <input key={value} name="limit_pct" {...fieldAria(id, error)} defaultValue={value} inputMode="numeric" autoComplete="off" maxLength={3} className={fieldClass} />
      </FormField>
      <FormAlert message={state.error} />
      <SavedNote done={state.done} />
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? t("sch.saving") : t("fd.disc.limitSave")}
      </Button>
    </form>
  );
}
