"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import type { components } from "@fss/api-client";
import { FormAlert } from "@/components/auth/form-bits";
import { SavedNote } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { fieldAria, FormField } from "@/components/ui/form-field";
import { initialAuthState } from "@/lib/auth/form-state";
import { saveClassFees, saveHead } from "@/lib/fee-desk/actions";
import { amountInput } from "@/lib/fee-desk/amount";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";

type Head = components["schemas"]["FeeHead"];
const FREQUENCIES = ["monthly", "quarterly", "annual", "one_time"] as const;
const KINDS = ["primary", "additional"] as const;

/** Add a fee head, or edit `head`. */
export function HeadForm({ head }: { head?: Head }) {
  const t = getT();
  const id = useId();
  const [state, formAction, pending] = useActionState(keepOnFailure(saveHead, "fd.err.noAnswer"), initialAuthState);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.done && !head) ref.current?.reset();
  }, [state, head]);
  const v = state.values ?? {};
  const nameError = state.fields?.name;
  return (
    <form ref={ref} action={formAction} className="flex flex-col gap-3">
      {head ? <input type="hidden" name="head_id" value={head.id} /> : <p className="font-semibold">{t("fd.setup.newHead")}</p>}
      <FormField id={id} label={t("fd.setup.headName")} error={nameError}>
        <input name="name" {...fieldAria(id, nameError)} defaultValue={v.name ?? head?.name} maxLength={100} autoComplete="off" className={fieldClass} />
      </FormField>
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t("fd.setup.frequency")}
        <select key={v.frequency ?? head?.frequency ?? "monthly"} name="frequency" defaultValue={v.frequency ?? head?.frequency ?? "monthly"} className={fieldClass}>
          {FREQUENCIES.map((f) => (
            <option key={f} value={f}>
              {t(`fd.freq.${f}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t("fd.setup.kind")}
        <select key={v.kind ?? head?.kind ?? "primary"} name="kind" defaultValue={v.kind ?? head?.kind ?? "primary"} className={fieldClass}>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`fd.kind.${k}`)}
            </option>
          ))}
        </select>
      </label>
      <FormAlert message={state.error} />
      <SavedNote done={state.done} />
      <Button type="submit" disabled={pending}>
        {pending ? t("sch.saving") : head ? t("sch.save") : t("fd.setup.addHead")}
      </Button>
    </form>
  );
}

export function ClassFeesForm({
  classId,
  className,
  heads,
}: {
  classId: string;
  className: string;
  heads: { id: string; name: string; frequency: Head["frequency"]; amount_minor: number | null }[];
}) {
  const t = getT();
  const [state, formAction, pending] = useActionState(keepOnFailure(saveClassFees, "fd.err.noAnswer"), initialAuthState);
  return (
    <form action={formAction} aria-label={t("fd.setup.feesOf", { name: className })} className="flex flex-col gap-3 pt-2">
      <input type="hidden" name="class_id" value={classId} />
      {heads.map((h) => {
        const name = `amount:${h.id}`;
        const id = `${classId}-${h.id}`;
        const error = state.fields?.[name];
        return (
          <FormField key={h.id} id={id} label={`${h.name} (${t(`fd.freq.${h.frequency}`)}, Rs)`} error={error}>
            <input
              name={name}
              {...fieldAria(id, error)}
              defaultValue={state.values?.[name] ?? (h.amount_minor === null ? "" : amountInput(h.amount_minor))}
              inputMode="decimal"
              autoComplete="off"
              className={fieldClass}
            />
          </FormField>
        );
      })}
      <p className="text-xs text-muted-foreground">{t("fd.setup.emptyHint")}</p>
      <FormAlert message={state.error} />
      <SavedNote done={state.done} />
      <Button type="submit" disabled={pending}>
        {pending ? t("sch.saving") : t("fd.setup.saveFees")}
      </Button>
    </form>
  );
}
