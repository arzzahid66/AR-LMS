"use client";

import { useActionState, useId, useState } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { initialAuthState } from "@/lib/auth/form-state";
import { reversePayment, voidChallan } from "@/lib/fee-desk/actions";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";

/** A destructive fee action: the first button opens the warning and the reason box, the second one does it. */
export function ReasonForm({ kind, id, warning }: { kind: "reverse" | "void"; id: string; warning: string }) {
  const t = getT();
  const [state, formAction, pending] = useActionState(keepOnFailure(kind === "reverse" ? reversePayment : voidChallan, "fd.err.noAnswer"), initialAuthState);
  const [open, setOpen] = useState(false);
  const fieldId = useId();
  if (!open) {
    return (
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        {t(`fd.${kind}.open`)}
      </Button>
    );
  }
  return (
    <Card>
      <form action={formAction} className="flex flex-col gap-3">
        <CardDescription>{warning}</CardDescription>
        <input type="hidden" name="id" value={id} />
        <label htmlFor={fieldId} className="text-sm font-medium">
          {t("fees.reason")}
        </label>
        <input id={fieldId} name="reason" required maxLength={500} autoFocus defaultValue={state.values?.reason} className={fieldClass} />
        <FormAlert message={state.error} />
        <Button type="submit" disabled={pending}>
          {pending ? t("sch.saving") : t(`fd.${kind}.confirm`)}
        </Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={() => setOpen(false)}>
          {t("fd.cancel")}
        </Button>
      </form>
    </Card>
  );
}
