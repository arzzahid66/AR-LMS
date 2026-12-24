"use client";

import { useRef, useState, useSyncExternalStore, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { unstable_rethrow, useRouter } from "next/navigation";
import { FormAlert } from "@/components/auth/form-bits";
import { Line, rupees } from "@/components/fee-desk/line";
import { PendingCard } from "@/components/fee-desk/pending-card";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { fieldAria, FormField } from "@/components/ui/form-field";
import { collectPayment } from "@/lib/fee-desk/actions";
import { amountInput, readAmount } from "@/lib/fee-desk/amount";
import { clearAttempt, keepAttempt, newKey, parseAttempt, readAttempt, subscribeAttempts, type Attempt } from "@/lib/fee-desk/attempt";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";

type Method = "cash" | "bank";

// A refusal can appear below the fold on a small phone.
const reveal = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

export type TodayPayment = { id: string; receipt_no: string; amount_minor: number; received_by_name: string; reversed: boolean };

/**
 * Amount and method, then a check screen showing what remains, then save. While an earlier save has no answer,
 * only checking it is offered: a second amount could record the same money twice.
 */
export function CollectForm({ owner, studentId, balanceMinor, today }: { owner: string; studentId: string; balanceMinor: number; today: TodayPayment[] }) {
  const t = getT();
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<Method>("cash");
  const [reference, setReference] = useState("");
  const [errors, setErrors] = useState<{ amount?: string; reference?: string }>({});
  const [checking, setChecking] = useState<number | null>(null); // paisa being confirmed
  const [error, setError] = useState("");
  const [refused, setRefused] = useState<{ known: string[]; resend: boolean } | null>(null);
  const [sent, setSent] = useState<{ attempt: Attempt; resend: boolean } | null>(null); // being saved now
  const [, startSaving] = useTransition();
  const busy = useRef(false); // a second tap can land before the button is disabled
  const raw = useSyncExternalStore(subscribeAttempts, () => readAttempt(owner, studentId), () => null);
  const stored = parseAttempt(raw, studentId);
  // While a first save is in flight the check screen stays; the stored copy is only offered once it has no answer.
  const pending = sent ? (sent.resend ? sent.attempt : null) : stored;

  const review = (event: FormEvent) => {
    event.preventDefault();
    const read = readAmount(amount);
    const next = {
      amount: !read.ok ? t(`fd.amount.${read.error}`) : read.minor > balanceMinor ? t("fd.err.overBalance") : undefined,
      reference: method === "bank" && !reference.trim() ? t("fd.err.reference") : undefined,
    };
    setErrors(next);
    setError("");
    setRefused(null);
    if (read.ok && !next.amount && !next.reference) setChecking(read.minor);
  };

  const send = (attempt: Attempt, resend: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setError("");
    setRefused(null);
    const known = today.map((p) => p.id);
    keepAttempt(owner, attempt); // before sending: a reload must not lose the key
    setSent({ attempt, resend });
    startSaving(async () => {
      try {
        const result = await collectPayment({ ...attempt, owner, resend });
        if (result.ok) {
          clearAttempt(owner, studentId, attempt.idempotency_key);
          router.push(`/admin/fees/receipts/${result.id}${result.repeated ? "?repeat=1" : ""}`);
          return; // stays "saving" until the receipt opens
        }
        if (result.settled) {
          clearAttempt(owner, studentId, attempt.idempotency_key);
          setChecking(null);
        }
        if (result.overBalance) setRefused({ known, resend });
        else setError(result.error);
      } catch (e) {
        unstable_rethrow(e); // redirect to login: the attempt stays for after signing in
        setError(t("fd.err.unknownOutcome")); // connection lost
      }
      setSent(null);
      busy.current = false;
    });
  };
  const save = (minor: number) =>
    send({ student_id: studentId, amount_minor: minor, method, reference: reference.trim() || null, idempotency_key: newKey(), made_at: new Date().toISOString() }, false);

  if (pending) {
    // Sends nothing: only this tab's copy goes. Back to an empty form, never to the old check screen.
    const forget = () => {
      clearAttempt(owner, studentId, pending.idempotency_key);
      setError("");
      setChecking(null);
      setAmount("");
      setReference("");
    };
    return <PendingCard attempt={pending} sending={sent !== null} error={error} onSend={() => send(pending, true)} onForget={forget} />;
  }

  // Someone else collected (or a challan was voided) after this page was drawn.
  const others = refused && !refused.resend ? today.filter((p) => !p.reversed && !refused.known.includes(p.id)) : [];
  const notice = refused ? (
    <div ref={reveal} role="alert" className="flex flex-col gap-1 rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
      <p className="font-semibold">{t(others.length > 0 ? "fd.refused.other" : "fd.refused.changed")}</p>
      {others.map((p) => (
        <Link key={p.id} href={`/admin/fees/receipts/${p.id}`} className="inline-flex min-h-11 items-center break-words underline">
          {t("fd.refused.receipt", { receipt: p.receipt_no, amount: rupees(p.amount_minor), name: p.received_by_name })}
        </Link>
      ))}
    </div>
  ) : null;

  // Nothing due: no form, but a refusal stays readable.
  if (balanceMinor <= 0 && !sent) {
    return (
      <>
        {notice}
        <FormAlert message={error} />
      </>
    );
  }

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
        <Button type="button" disabled={sent !== null} onClick={() => save(checking)}>
          {sent ? t("sch.saving") : t("fd.collect.confirm", { amount: rupees(checking) })}
        </Button>
        <Button type="button" variant="outline" disabled={sent !== null} onClick={() => setChecking(null)}>
          {t("fd.collect.change")}
        </Button>
      </Card>
    );
  }

  return (
    <Card className="flex flex-col gap-3">
      {notice}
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
