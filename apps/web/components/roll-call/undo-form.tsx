"use client";

import { useMemo } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { SavedNote } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { getT } from "@/lib/i18n";
import { saveUndoMinutes } from "@/lib/roll-call/actions";
import { undoSchema } from "@/lib/roll-call/undo";

export function UndoForm({ minutes }: { minutes: number }) {
  const t = getT();
  const schema = useMemo(() => undoSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(saveUndoMinutes, schema);
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3 border-t pt-3">
      <FormAlert message={formError} />
      <AuthInput
        name="undo_minutes"
        id="undo-minutes"
        type="number"
        inputMode="numeric"
        min={0}
        max={30}
        label={t("al.office.undo")}
        hint={t("al.office.undoHint")}
        defaultValue={state.values?.undo_minutes ?? String(minutes)}
        error={errors.undo_minutes}
      />
      <SavedNote done={state.done} />
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? t("sch.saving") : t("sch.save")}
      </Button>
    </form>
  );
}
