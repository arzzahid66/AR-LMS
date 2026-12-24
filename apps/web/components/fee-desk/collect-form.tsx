"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { FormAlert } from "@/components/auth/form-bits";
import { Line, rupees } from "@/components/fee-desk/line";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { fieldAria, FormField } from "@/components/ui/form-field";
import { collectPayment } from "@/lib/fee-desk/actions";
import { amountInput, readAmount } from "@/lib/fee-desk/amount";
import { attemptKey, type Attempts } from "@/lib/fee-desk/attempt";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";

type Method = "cash" | "bank";

/** Amount and method, then a check screen showing what remains, then save. */
export function CollectForm({ studentId, balanceMinor }: { studentId: string; balanceMinor: number }) {
  const t = getT();
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<Method>("cash");
  const [reference, setReference] = useState("");
  const [errors, setErrors] = useState<{ amount?: string; reference?: string }>({});
  const [checking, setChecking] = useState<number | null>(null); // paisa being confirmed
  const [error, setError] = useState("");
  const [saving, startSaving] = useTransition();
  const [done, setDone] = useState(false);
  const attempts = useRef<Attempts>(new Map());
  const busy = useRef(false); // a second tap can land before the button is disabled

  const review = (event: FormEvent) => {
    event.preventDefault();
    const read = readAmount(amount);
    const next = {
      amount: !read.ok ? t(`fd.amount.${read.error}`) : read.minor > balanceMinor ? t("fd.err.overBalance") : undefined,
      reference: method === "bank" && !reference.trim() ? t("fd.err.reference") : undefined,
    };
    setErrors(next);
    setError("");
    if (read.ok && !next.amount && !next.reference) setChecking(read.minor);
  };

  const save = (minor: number) => {
    if (busy.current) return;
    busy.current = true;
    setError("");
    const idempotency_key = attemptKey(attempts.current, studentId, minor, method);
    startSaving(async () => {
      try {
        const result = await collectPayment({
          student_id: studentId,
          amount_minor: minor,
          method,
          reference: reference.trim() || null,
          idempotency_key,
        });
        if (result.ok) {
          attempts.current.clear();
          setDone(true);
          router.push(`/admin/fees/receipts/${result.id}${result.repeated ? "?repeat=1" : ""}`);
          return;
        }
        setError(result.error);
      } catch (e) {
        unstable_rethrow(e); // redirect to login
        setError(t("fd.err.unknownOutcome")); // connection lost: the same key is sent again
      }
      busy.current = false;
    });
  };

  if (checking !== null) {
    return (
      <Card className="flex flex-col gap-3">
        <CardTitle>{t("collect.previewTitle")}</CardTitle>
        <dl className="flex flex-col gap-1">
          <Line label={t("fd.collect.balanceNow")} value={formatRupees(balanceMinor)} />
          <Line label={t("fd.collect.receiving", { method: t(`fd.method.${method}`) })} value={formatRupees(checking)} strong />
          {reference.trim() ? <Line label={t("collect.reference")} value={reference.trim()} /> : null}
          <Line label={t("fd.collect.remains")} value={formatRupees(Math.max(balanceMinor - checking, 0))} strong />
        </dl>
        <FormAlert message={error} />
        <Button type="button" disabled={saving || done} onClick={() => save(checking)}>
          {saving || done ? t("sch.saving") : t("fd.collect.confirm", { amount: rupees(checking) })}
        </Button>
        <Button type="button" variant="outline" disabled={saving || done} onClick={() => setChecking(null)}>
          {t("fd.collect.change")}
        </Button>
      </Card>
    );
  }

  return (
    <Card>
      <form onSubmit={review} noValidate className="flex flex-col gap-3">
        <FormField id="amount" label={t("collect.amount")} hint={t("collect.amountHint")} error={errors.amount}>
          <div className="flex gap-2">
            <input
              {...fieldAria("amount", errors.amount)}
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className={fieldClass}
            />
            <Button type="button" variant="outline" onClick={() => setAmount(amountInput(balanceMinor))}>
              {t("collect.full")}
            </Button>
          </div>
        </FormField>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("collect.method")}
          <select value={method} onChange={(e) => setMethod(e.target.value as Method)} className={fieldClass}>
            <option value="cash">{t("fd.method.cash")}</option>
            <option value="bank">{t("fd.method.bank")}</option>
          </select>
        </label>
        {method === "bank" ? (
          <FormField id="reference" label={t("collect.reference")} hint={t("collect.referenceHint")} error={errors.reference}>
            <input
              {...fieldAria("reference", errors.reference)}
              maxLength={100}
              autoComplete="off"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              className={fieldClass}
            />
          </FormField>
        ) : null}
        <FormAlert message={error} />
        <Button type="submit">{t("fd.collect.review")}</Button>
      </form>
    </Card>
  );
}
