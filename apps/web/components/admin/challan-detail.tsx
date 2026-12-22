"use client";

import { useState } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { FeeStatusBadge } from "@/components/admin/badges";
import { useSchoolStore } from "@/components/admin/school-store";
import { BackLink } from "@/components/admin/student-detail";
import { PrototypeNote } from "@/components/platform/prototype-note";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import {
  carriedChallans,
  challanPaid,
  challanStatus,
  challanStudentId,
  challanTotal,
  payableMinor,
  reversalOf,
  reversePayment,
} from "@/lib/fees";
import { formatDate, formatDateTime, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { fullName, nextReceiptNo, nowOn, sectionLabel } from "@/lib/school";
import type { Payment } from "@/mocks/school-types";

/** One challan: lines, previous balance, payments. No edit, delete or "mark as paid" (RULES R4). */
export function ChallanDetail({ id }: { id: string }) {
  const t = getT();
  const { data } = useSchoolStore();
  const challan = data.challans.find((c) => c.id === id);
  if (!challan) notFound();

  const student = data.students.find((s) => s.id === challanStudentId(data, id));
  const lines = data.items.filter((i) => i.challan_id === id && !i.carried_from_challan_id);
  const carried = carriedChallans(data, id);
  const total = challanTotal(data, id);
  const paid = challanPaid(data, id);
  const payable = payableMinor(data, id);
  const allocations = data.allocations.filter((a) => a.challan_id === id);
  const payments = allocations.map((a) => ({ allocation: a, payment: data.payments.find((p) => p.id === a.payment_id)! }));

  return (
    <div className="flex flex-col gap-4">
      <BackLink href="/admin/fees" label={t("fees.back")} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold">{challan.challan_no}</h1>
            <FeeStatusBadge status={challanStatus(data, challan, data.today)} />
          </div>
          <p className="text-sm text-muted-foreground">
            {formatMonth(challan.period)} · {t("fees.due", { date: formatDate(challan.due_date) })}
          </p>
          {student ? (
            <p className="text-sm">
              <Link href={`/admin/students/${student.id}`} className="inline-flex min-h-11 items-center underline">
                {fullName(student)} · {student.admission_no} · {sectionLabel(data, student.section_id)}
              </Link>
            </p>
          ) : null}
        </div>
        {payable > 0 ? (
          <Link href={`/admin/fees/collect?challan=${id}`} className={buttonVariants({ className: "w-full sm:w-auto" })}>
            {t("fees.collect")}
          </Link>
        ) : null}
      </div>

      <Card>
        <CardTitle>{t("fees.lines")}</CardTitle>
        <ul className="mt-2 divide-y text-sm">
          {lines.map((l) => (
            <li key={l.id} className="flex justify-between gap-3 py-2">
              <span>{l.description}</span>
              <span className="tabular-nums">{formatRupees(l.amount_minor)}</span>
            </li>
          ))}
          <li className="flex justify-between gap-3 py-2 font-semibold">
            <span>{t("fees.total")}</span>
            <span className="tabular-nums">{formatRupees(total)}</span>
          </li>
          <li className="flex justify-between gap-3 py-2">
            <span>{t("fees.paidFromPayments")}</span>
            <span className="tabular-nums">{formatRupees(paid)}</span>
          </li>
          <li className="flex justify-between gap-3 py-2 font-semibold">
            <span>{t("fees.balance")}</span>
            <span className="tabular-nums">{formatRupees(total - paid)}</span>
          </li>
        </ul>
      </Card>

      {carried.length > 0 ? (
        <Card>
          <CardTitle>{t("fees.previousBalance")}</CardTitle>
          <ul className="mt-2 divide-y text-sm">
            {carried.map((c) => (
              <li key={c.challan.id}>
                <Link href={`/admin/fees/challans/${c.challan.id}`} className="flex min-h-11 items-center justify-between gap-3 py-2 hover:bg-muted">
                  <span className="underline">
                    {c.challan.challan_no} · {formatMonth(c.challan.period)}
                  </span>
                  <span className="tabular-nums">{t("fees.stillDue", { amount: formatRupees(Math.max(c.balance, 0)) })}</span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm font-semibold">{t("fees.payableNow", { amount: formatRupees(payable) })}</p>
        </Card>
      ) : null}

      <Card>
        <CardTitle>{t("fees.payments")}</CardTitle>
        {payments.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">{t("fees.noPayments")}</p>
        ) : (
          <ul className="mt-2 divide-y text-sm">
            {payments.map(({ allocation, payment }) => (
              <PaymentRow key={`${payment.id}-${allocation.challan_id}`} payment={payment} amountHere={allocation.amount_minor} />
            ))}
          </ul>
        )}
      </Card>
      <PrototypeNote />
      <p className="text-sm text-muted-foreground">{t("common.historySoon")}</p>
    </div>
  );
}

function PaymentRow({ payment, amountHere }: { payment: Payment; amountHere: number }) {
  const t = getT();
  const { data, role, addPayment, newId } = useSchoolStore();
  const [reversing, setReversing] = useState(false);
  const reversal = reversalOf(data, payment.id);
  const original = payment.reverses_payment_id ? data.payments.find((p) => p.id === payment.reverses_payment_id) : undefined;
  const canReverse = !payment.reverses_payment_id && !reversal;

  return (
    <li className="py-2">
      <div className="flex justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">
            {payment.receipt_no} · {t(`method.${payment.method}`)}
          </p>
          <p className="text-xs text-muted-foreground">{formatDateTime(payment.received_at)}</p>
          {original ? <p className="text-xs">{t("fees.reversalOf", { receipt: original.receipt_no, reason: payment.reason ?? "" })}</p> : null}
          {reversal ? <p className="text-xs">{t("fees.reversedBy", { receipt: reversal.receipt_no })}</p> : null}
        </div>
        {/* dir="ltr": a reversal is negative; in RTL "-Rs 1,500" would show as "Rs 1,500-". */}
        <span dir="ltr" className="shrink-0 font-semibold tabular-nums">
          {formatRupees(amountHere)}
        </span>
      </div>
      {canReverse && !reversing ? (
        <Button variant="outline" className="mt-2" onClick={() => setReversing(true)}>
          {t("fees.reverse")}
        </Button>
      ) : null}
      {canReverse && reversing ? (
        <ReverseForm
          payment={payment}
          onCancel={() => setReversing(false)}
          onConfirm={(reason) => {
            addPayment(
              reversePayment(data, payment.id, {
                id: newId("pay"),
                receipt_no: nextReceiptNo(data),
                received_at: nowOn(data.today),
                received_by: role,
                reason,
              }),
            );
            setReversing(false);
          }}
        />
      ) : null}
    </li>
  );
}

function ReverseForm({ payment, onCancel, onConfirm }: { payment: Payment; onCancel: () => void; onConfirm: (reason: string) => void }) {
  const t = getT();
  const schema = z.object({ reason: z.string().trim().min(5, t("fees.err.reason")).max(200, t("fees.err.reasonLong")) });
  const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(schema), defaultValues: { reason: "" } });
  const id = `reason-${payment.id}`;
  return (
    <form onSubmit={handleSubmit((v) => onConfirm(v.reason))} noValidate className="mt-2 flex flex-col gap-3 rounded-md border p-3">
      <p className="text-sm">{t("fees.reverseWarning", { receipt: payment.receipt_no, amount: formatRupees(payment.amount_minor) })}</p>
      <FormField id={id} label={t("fees.reason")} error={errors.reason?.message}>
        <input {...register("reason")} {...fieldAria(id, errors.reason?.message)} className={fieldClass} />
      </FormField>
      <div className="flex flex-col-reverse gap-2 sm:flex-row">
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button type="submit">{t("fees.confirmReverse")}</Button>
      </div>
    </form>
  );
}
