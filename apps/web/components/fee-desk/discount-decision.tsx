"use client";

import { useActionState, useId, useState } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { initialAuthState } from "@/lib/auth/form-state";
import { decideDiscount } from "@/lib/fee-desk/discount-actions";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";

type Decision = "approve" | "reject" | "end";

/** Approve / reject / end. The first tap opens the reason box, the second one does it. */
export function DiscountDecision({
  id,
  decide,
  end,
  pendingRequest,
  list,
}: {
  id: string;
  decide: boolean;
  end: boolean;
  pendingRequest: boolean;
  list?: { tab: string; student?: string };
}) {
  const t = getT();
  const [state, formAction, pending] = useActionState(keepOnFailure(decideDiscount, "fd.err.noAnswer"), initialAuthState);
  const [open, setOpen] = useState<Decision | null>(null);
  // The button that opened the reason box gets the focus back on cancel.
  const [last, setLast] = useState<Decision | null>(null);
  const fieldId = useId();
  const endKey = pendingRequest ? "withdraw" : "end";
  const key = (d: Decision) => (d === "end" ? endKey : d);

  if (!open) {
    const choices: Decision[] = [...(decide ? (["approve", "reject"] as const) : []), ...(end ? (["end"] as const) : [])];
    return (
      <div className="flex flex-wrap gap-2">
        {choices.map((d) => (
          <Button key={d} type="button" variant={d === "approve" ? "default" : "outline"} className="flex-1" autoFocus={d === last} onClick={() => setOpen(d)}>
            {t(`fd.disc.${key(d)}.open`)}
          </Button>
        ))}
      </div>
    );
  }
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="decision" value={open} />
      {list ? <input type="hidden" name="tab" value={list.tab} /> : null}
      {list?.student ? <input type="hidden" name="student" value={list.student} /> : null}
      <label htmlFor={fieldId} className="text-sm font-medium">
        {t("fees.reason")}
      </label>
      <input id={fieldId} name="reason" required maxLength={500} autoFocus defaultValue={state.values?.reason} className={fieldClass} />
      <FormAlert message={state.error} />
      {state.stale ? (
        // Someone else decided first: nothing here can be confirmed any more.
        <Button type="button" variant="outline" onClick={() => window.location.reload()}>
          {t("fd.reload")}
        </Button>
      ) : (
        <>
          <Button type="submit" disabled={pending}>
            {pending ? t("sch.saving") : t(`fd.disc.${key(open)}.confirm`)}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              setLast(open);
              setOpen(null);
            }}
          >
            {t("fd.cancel")}
          </Button>
        </>
      )}
    </form>
  );
}
