"use client";

import { useState, useTransition, type FormEvent } from "react";
import { unstable_rethrow } from "next/navigation";
import { FormAlert } from "@/components/auth/form-bits";
import { Line } from "@/components/fee-desk/line";
import { Button } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { fieldAria, FormField } from "@/components/ui/form-field";
import { readAmount } from "@/lib/fee-desk/amount";
import { amountOff, DISCOUNT_TYPES, discountOutcome, readPercent, type DiscountType } from "@/lib/fee-desk/discount";
import { createDiscount } from "@/lib/fee-desk/discount-actions";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";

/** `charge`: the class fee for this student; null = none set, undefined = could not be read. */
export type HeadChoice = { id: string; name: string; charge: number | null | undefined };

/** Ask for a discount. Says before saving whether it applies at once and what remains to pay. */
export function DiscountForm({ studentId, heads, limitPct, ownAuto, month }: { studentId: string; heads: HeadChoice[]; limitPct: number; ownAuto: boolean; month: string }) {
  const t = getT();
  const [open, setOpen] = useState(false);
  const [closed, setClosed] = useState(false); // after cancel or save the focus returns to the button
  const [headId, setHeadId] = useState(heads[0]?.id ?? "");
  const [type, setType] = useState<DiscountType>("percent");
  const [percent, setPercent] = useState("");
  const [amount, setAmount] = useState("");
  const [first, setFirst] = useState(month);
  const [last, setLast] = useState(month);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<{ value?: string; months?: string; reason?: string }>({});
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<"approved" | "pending" | null>(null);
  const [pending, start] = useTransition();

  const head = heads.find((h) => h.id === headId) ?? heads[0];
  const fixed = readAmount(amount);
  const value = type === "waiver" ? null : type === "percent" ? readPercent(percent) : fixed.ok ? fixed.minor : null;
  const complete = type === "waiver" || value !== null;
  const outcome = head && complete ? discountOutcome(type, value, head.charge, limitPct, ownAuto) : null;

  if (!open) {
    return (
      <div className="flex flex-col gap-2">
        {saved ? (
          <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm font-medium">
            {t(saved === "approved" ? "fd.disc.savedApproved" : "fd.disc.savedPending")}
          </p>
        ) : null}
        <Button type="button" variant="outline" autoFocus={closed} onClick={() => setOpen(true)}>
          {t("fd.disc.ask")}
        </Button>
      </div>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    if (type === "percent" && value === null) next.value = t("fd.disc.percentError");
    if (type === "fixed" && !fixed.ok) next.value = t(`fd.amount.${fixed.error}`);
    if (!first || !last || first > last) next.months = t("fd.disc.monthsError");
    if (!reason.trim()) next.reason = t("fd.err.reason");
    setErrors(next);
    setError("");
    if (Object.keys(next).length > 0) {
      // The mistake may be above the fold: go to the first marked field once it is drawn.
      const form = event.currentTarget as HTMLFormElement;
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    if (!head) return;
    start(async () => {
      try {
        const r = await createDiscount({ student_id: studentId, fee_head_id: head.id, type, value, first_period: first, last_period: last, reason: reason.trim() });
        if (!r.ok) return setError(r.error);
        setSaved(r.status);
        setClosed(true);
        setOpen(false);
        setPercent("");
        setAmount("");
        setReason("");
      } catch (e) {
        unstable_rethrow(e);
        setError(t("sch.err.unavailable"));
      }
    });
  };

  if (!head) return <CardDescription>{t("fd.disc.noHeads")}</CardDescription>;

  return (
    <Card>
      <form onSubmit={submit} noValidate aria-label={t("fd.disc.ask")} className="flex flex-col gap-3">
        <p className="font-semibold">{t("fd.disc.ask")}</p>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fd.disc.head")}
          <select autoFocus value={head.id} onChange={(e) => setHeadId(e.target.value)} className={fieldClass}>
            {heads.map((h) => (
              <option key={h.id} value={h.id}>
                {h.charge ? `${h.name} (${formatRupees(h.charge)})` : h.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fd.disc.typeLabel")}
          <select value={type} onChange={(e) => setType(e.target.value as DiscountType)} className={fieldClass}>
            {DISCOUNT_TYPES.map((k) => (
              <option key={k} value={k}>
                {t(`fd.disc.type.${k}`)}
              </option>
            ))}
          </select>
        </label>
        {type === "percent" ? (
          <FormField id="disc-percent" label={t("fd.disc.percentLabel")} error={errors.value}>
            <input {...fieldAria("disc-percent", errors.value)} value={percent} onChange={(e) => setPercent(e.target.value)} inputMode="numeric" maxLength={3} autoComplete="off" className={fieldClass} />
          </FormField>
        ) : type === "fixed" ? (
          <FormField id="disc-amount" label={t("fd.disc.amountLabel")} error={errors.value}>
            <input {...fieldAria("disc-amount", errors.value)} value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoComplete="off" className={fieldClass} />
          </FormField>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm font-medium">
            {t("fd.disc.first")}
            <input type="month" value={first} aria-invalid={errors.months ? true : undefined} onChange={(e) => setFirst(e.target.value)} className={fieldClass} />
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            {t("fd.disc.last")}
            <input type="month" value={last} min={first} aria-invalid={errors.months ? true : undefined} onChange={(e) => setLast(e.target.value)} className={fieldClass} />
          </label>
        </div>
        <FormAlert message={errors.months} />
        <FormField id="disc-reason" label={t("fees.reason")} error={errors.reason}>
          <input {...fieldAria("disc-reason", errors.reason)} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoComplete="off" className={fieldClass} />
        </FormField>

        <div data-testid="discount-result" aria-live="polite" className="flex flex-col gap-1 rounded-md bg-muted p-3 text-sm">
          {outcome === null ? (
            <p>{t("fd.disc.enterValue")}</p>
          ) : (
            <>
              {head.charge ? (
                <dl className="flex flex-col gap-1">
                  <Line label={t("fd.disc.classFee")} value={formatRupees(head.charge)} />
                  <Line label={t("fd.disc.off")} value={formatRupees(-amountOff(type, value, head.charge))} />
                  <Line label={t("fd.disc.toPay")} value={formatRupees(head.charge - amountOff(type, value, head.charge))} strong />
                </dl>
              ) : head.charge === null ? (
                <p>{t("fd.disc.noClassFee")}</p>
              ) : null}
              <p className="font-semibold">{t(`fd.disc.outcome.${outcome}`, { limit: String(limitPct) })}</p>
            </>
          )}
        </div>
        <FormAlert message={error} />
        <Button type="submit" disabled={pending}>
          {pending ? t("sch.saving") : t("fd.disc.save")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={() => {
            setClosed(true);
            setOpen(false);
          }}
        >
          {t("fd.cancel")}
        </Button>
      </form>
    </Card>
  );
}
