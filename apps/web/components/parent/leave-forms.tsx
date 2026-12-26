"use client";

import { useActionState, useMemo, useState } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { askLeave, withdrawLeave } from "@/lib/leave/actions";
import { TEXT_MAX, askSchema } from "@/lib/leave/rules";
import { cn } from "@/lib/utils";

// No connection to our own server: keep the page and what was typed, not the error screen.
const orLost = (run: typeof askLeave) => async (prev: AuthFormState, form: FormData): Promise<AuthFormState> => {
  try {
    return await run(prev, form);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error; // redirects and server faults go on
    return { error: getT()("lv.err.lost"), values: Object.fromEntries(form) as Record<string, string> };
  }
};
const ask = orLost(askLeave);
const withdraw = orLost(withdrawLeave);

export function LeaveForm({ studentId, earliest, latest, maxDays }: { studentId: string; earliest: string; latest: string; maxDays: number }) {
  const t = getT();
  const schema = useMemo(() => askSchema(t, { earliest, latest, maxDays }), [t, earliest, latest, maxDays]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(ask, schema);
  const [picked, setPicked] = useState("");
  const from = picked || state.values?.from_date || "";
  return (
    <Card>
      <form action={formAction} onSubmit={onSubmit} onReset={() => setPicked("")} noValidate className="flex flex-col gap-3">
        <CardTitle>{t("lv.ask")}</CardTitle>
        <p className="text-sm text-muted-foreground">{t("lv.limits", { from: formatDate(earliest), to: formatDate(latest), days: String(maxDays) })}</p>
        <input type="hidden" name="student_id" value={studentId} />
        <AuthInput
          name="from_date"
          type="date"
          min={earliest}
          max={latest}
          label={t("lv.from")}
          defaultValue={state.values?.from_date ?? ""}
          onChange={(e) => setPicked(e.target.value)}
          error={errors.from_date}
        />
        <AuthInput
          name="to_date"
          type="date"
          min={from > earliest ? from : earliest}
          max={latest}
          label={t("lv.to")}
          hint={t("lv.toHint")}
          defaultValue={state.values?.to_date ?? ""}
          error={errors.to_date}
        />
        <FormField id="leave-reason" label={t("lv.reason")} hint={t("lv.reasonHint")} error={errors.reason}>
          <textarea
            name="reason"
            dir="auto"
            rows={3}
            maxLength={TEXT_MAX}
            defaultValue={state.values?.reason ?? ""}
            className={cn(fieldClass, "py-2")}
            {...fieldAria("leave-reason", errors.reason)}
          />
        </FormField>
        <FormAlert message={formError} />
        {state.done ? (
          <p role="status" className="rounded-md bg-success px-3 py-2 text-sm font-medium text-success-foreground">
            {t("lv.sent")}
          </p>
        ) : null}
        <Button type="submit" disabled={pending}>
          {pending ? t("lv.sending") : t("lv.send")}
        </Button>
      </form>
    </Card>
  );
}

/** Withdraw with a second tap to confirm. */
export function Withdraw({ studentId, requestId, allowed, approved }: { studentId: string; requestId: string; allowed: boolean; approved: boolean }) {
  const t = getT();
  const [state, formAction, pending] = useActionState(withdraw, initialAuthState);
  const [asking, setAsking] = useState(false);
  return (
    <>
      <FormAlert message={state.error} />
      {!allowed ? null : (
        <form action={formAction} className="flex flex-col gap-2">
          <input type="hidden" name="student_id" value={studentId} />
          <input type="hidden" name="request_id" value={requestId} />
          {asking ? (
            <>
              <p className="text-sm font-medium">{t("lv.withdrawSure")}</p>
              <div className="flex gap-2">
                <Button type="button" variant="outline" className="flex-1" onClick={() => setAsking(false)} disabled={pending}>
                  {t("lv.keep")}
                </Button>
                {/* key: not the same element as "Withdraw", so one tap can never do both */}
                <Button key="yes" type="submit" className="flex-1" disabled={pending}>
                  {pending ? t("sch.saving") : t("lv.withdrawYes")}
                </Button>
              </div>
            </>
          ) : (
            <Button key="ask" type="button" variant="outline" className="self-start" onClick={() => setAsking(true)}>
              {t("lv.withdraw")}
            </Button>
          )}
          {approved ? <p className="text-xs text-muted-foreground">{t("lv.withdrawUntil")}</p> : null}
        </form>
      )}
    </>
  );
}
