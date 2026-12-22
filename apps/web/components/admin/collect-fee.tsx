"use client";

import { useState } from "react";
import Link from "next/link";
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
import { allocate, challanBalance, challanStatus, challanStudentId, payableMinor, recordPayment } from "@/lib/fees";
import { formatDateTime, formatMonth } from "@/lib/format";
import { getT, type Translate } from "@/lib/i18n";
import { formatRupees, parseRupees } from "@/lib/money";
import { fullName, nextReceiptNo, nowOn, sectionLabel } from "@/lib/school";
import type { FeeChallan, Payment, PaymentAllocation, PaymentMethod, SchoolData } from "@/mocks/school-types";

type Draft = { amount_minor: number; method: PaymentMethod; reference: string };

/** Counter collection: find a challan, take full or part payment, preview, confirm, show receipt. */
export function CollectFee({ initialChallanId }: { initialChallanId?: string }) {
  const t = getT();
  const { data } = useSchoolStore();
  const [query, setQuery] = useState("");
  const [challanId, setChallanId] = useState(
    initialChallanId && data.challans.some((c) => c.id === initialChallanId) ? initialChallanId : undefined,
  );
  const [draft, setDraft] = useState<Draft>();
  const [receipt, setReceipt] = useState<{ payment: Payment; allocations: PaymentAllocation[] }>();

  const reset = () => {
    setChallanId(undefined);
    setDraft(undefined);
    setReceipt(undefined);
    setQuery("");
  };

  const challan = challanId ? data.challans.find((c) => c.id === challanId) : undefined;

  return (
    <div className="flex flex-col gap-4">
      <BackLink href="/admin/fees" label={t("fees.back")} />
      <h1 className="text-xl font-semibold">{t("fees.collect")}</h1>

      {receipt && challan ? (
        <Receipt data={data} challan={challan} receipt={receipt} onAnother={reset} />
      ) : challan && draft ? (
        <Preview challan={challan} draft={draft} onBack={() => setDraft(undefined)} onDone={setReceipt} />
      ) : challan ? (
        <AmountForm challan={challan} onChange={() => setChallanId(undefined)} onNext={setDraft} />
      ) : (
        <Search query={query} setQuery={setQuery} onPick={setChallanId} />
      )}
      <PrototypeNote />
    </div>
  );
}

/** Latest challan per student with something to pay (it carries older unpaid challans). */
function findChallans(data: SchoolData, query: string): FeeChallan[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const exact = data.challans.filter((c) => c.challan_no.toLowerCase() === q);
  if (exact.length > 0) return exact;
  const familyIds = data.families.filter((f) => f.family_no.toLowerCase() === q).map((f) => f.id);
  const students = data.students.filter((s) => s.admission_no.toLowerCase() === q || familyIds.includes(s.family_id));
  return students.flatMap((s) => {
    const latest = data.challans
      .filter((c) => challanStudentId(data, c.id) === s.id)
      .sort((a, b) => b.period.localeCompare(a.period))[0];
    return latest && payableMinor(data, latest.id) > 0 ? [latest] : [];
  });
}

function Search({ query, setQuery, onPick }: { query: string; setQuery: (q: string) => void; onPick: (id: string) => void }) {
  const t = getT();
  const { data } = useSchoolStore();
  const results = findChallans(data, query);
  return (
    <Card className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t("collect.find")}
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("collect.findPlaceholder")} className={fieldClass} autoFocus />
      </label>
      {query.trim().length >= 2 && results.length === 0 ? <p className="text-sm text-muted-foreground">{t("collect.noResults")}</p> : null}
      <ul className="flex flex-col gap-2">
        {results.map((c) => {
          const student = data.students.find((s) => s.id === challanStudentId(data, c.id));
          return (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => onPick(c.id)}
                className="flex min-h-11 w-full items-center gap-3 rounded-md border px-3 py-2 text-start hover:bg-muted"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{student ? fullName(student) : ""}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {c.challan_no} · {student ? `${student.admission_no} · ${sectionLabel(data, student.section_id)}` : ""}
                  </span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums">{formatRupees(payableMinor(data, c.id))}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function amountSchema(t: Translate, payable: number) {
  return z
    .object({
      amount: z.string().refine((v) => parseRupees(v) !== null, t("collect.err.amount")),
      method: z.enum(["cash", "bank"], { error: t("collect.err.method") }),
      reference: z.string().trim().max(40, t("collect.err.referenceLong")),
    })
    .refine((v) => (parseRupees(v.amount) ?? 0) > 0, { path: ["amount"], message: t("collect.err.amountZero") })
    .refine((v) => (parseRupees(v.amount) ?? 0) <= payable, { path: ["amount"], message: t("collect.err.amountTooMuch", { max: formatRupees(payable) }) })
    .refine((v) => v.method !== "bank" || v.reference.length > 0, { path: ["reference"], message: t("collect.err.reference") });
}

function ChallanSummary({ challan }: { challan: FeeChallan }) {
  const t = getT();
  const { data } = useSchoolStore();
  const student = data.students.find((s) => s.id === challanStudentId(data, challan.id));
  return (
    <div className="text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-semibold">{student ? fullName(student) : ""}</p>
        <FeeStatusBadge status={challanStatus(data, challan, data.today)} />
      </div>
      <p className="text-muted-foreground">
        {challan.challan_no} · {formatMonth(challan.period)}
        {student ? ` · ${student.admission_no} · ${sectionLabel(data, student.section_id)}` : ""}
      </p>
      <p className="mt-2 text-base font-semibold">{t("fees.payableNow", { amount: formatRupees(payableMinor(data, challan.id)) })}</p>
    </div>
  );
}

function AmountForm({ challan, onChange, onNext }: { challan: FeeChallan; onChange: () => void; onNext: (d: Draft) => void }) {
  const t = getT();
  const { data } = useSchoolStore();
  const payable = payableMinor(data, challan.id);
  const full = formatRupees(payable).replace(/^Rs /, "");
  const { register, handleSubmit, setValue, formState: { errors } } = useForm({
    resolver: zodResolver(amountSchema(t, payable)),
    defaultValues: { amount: full, method: "cash" as PaymentMethod, reference: "" },
  });

  if (payable <= 0) {
    return (
      <Card className="flex flex-col items-start gap-3">
        <ChallanSummary challan={challan} />
        <p className="text-sm">{t("collect.nothingDue")}</p>
        <Button variant="outline" onClick={onChange}>
          {t("collect.findAnother")}
        </Button>
      </Card>
    );
  }

  return (
    <Card>
      <ChallanSummary challan={challan} />
      <form
        onSubmit={handleSubmit((v) => onNext({ amount_minor: parseRupees(v.amount)!, method: v.method, reference: v.reference }))}
        noValidate
        className="mt-4 flex flex-col gap-4"
      >
        <FormField id="amount" label={t("collect.amount")} error={errors.amount?.message} hint={t("collect.amountHint")}>
          <div className="flex gap-2">
            <input {...register("amount")} {...fieldAria("amount", errors.amount?.message)} inputMode="decimal" className={fieldClass} />
            <Button type="button" variant="outline" onClick={() => setValue("amount", full, { shouldValidate: true })}>
              {t("collect.full")}
            </Button>
          </div>
        </FormField>
        <fieldset>
          <legend className="text-sm font-medium">{t("collect.method")}</legend>
          <div className="mt-1 flex gap-2">
            {(["cash", "bank"] as const).map((m) => (
              <label key={m} className="flex min-h-11 flex-1 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm has-[:checked]:border-primary has-[:checked]:font-medium sm:flex-none">
                <input type="radio" value={m} {...register("method")} className="size-5" />
                {t(`method.${m}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <FormField id="reference" label={t("collect.reference")} error={errors.reference?.message} hint={t("collect.referenceHint")}>
          <input {...register("reference")} {...fieldAria("reference", errors.reference?.message)} className={fieldClass} />
        </FormField>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          <Button type="button" variant="outline" onClick={onChange}>
            {t("collect.findAnother")}
          </Button>
          <Button type="submit">{t("collect.preview")}</Button>
        </div>
      </form>
    </Card>
  );
}

/** Where the money went. On the receipt (`linked`) every challan is a link, so an older arrears challan can be found to reverse. */
function AllocationLines({ parts, data, linked }: { parts: { challan_id: string; amount_minor: number }[]; data: SchoolData; linked?: boolean }) {
  return (
    <ul className="divide-y text-sm">
      {parts.map((p) => {
        const c = data.challans.find((x) => x.id === p.challan_id)!;
        const label = `${c.challan_no} · ${formatMonth(c.period)}`;
        return (
          <li key={p.challan_id}>
            {linked ? (
              <Link href={`/admin/fees/challans/${c.id}`} className="flex min-h-11 items-center justify-between gap-3 py-2 hover:bg-muted">
                <span className="underline">{label}</span>
                <span className="tabular-nums">{formatRupees(p.amount_minor)}</span>
              </Link>
            ) : (
              <div className="flex justify-between gap-3 py-2">
                <span>{label}</span>
                <span className="tabular-nums">{formatRupees(p.amount_minor)}</span>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Preview({
  challan,
  draft,
  onBack,
  onDone,
}: {
  challan: FeeChallan;
  draft: Draft;
  onBack: () => void;
  onDone: (r: { payment: Payment; allocations: PaymentAllocation[] }) => void;
}) {
  const t = getT();
  const { data, role, addPayment, newId } = useSchoolStore();
  const parts = allocate(data, challan.id, draft.amount_minor);
  const after = payableMinor(data, challan.id) - draft.amount_minor;

  const confirm = () => {
    const rows = recordPayment(data, challan.id, {
      id: newId("pay"),
      receipt_no: nextReceiptNo(data),
      method: draft.method,
      amount_minor: draft.amount_minor,
      received_at: nowOn(data.today),
      received_by: role,
      reference: draft.reference || null,
    });
    addPayment(rows);
    onDone(rows);
  };

  return (
    <Card className="flex flex-col gap-3">
      <CardTitle>{t("collect.previewTitle")}</CardTitle>
      <ChallanSummary challan={challan} />
      <p className="text-sm">
        {t("collect.receiving", { amount: formatRupees(draft.amount_minor), method: t(`method.${draft.method}`) })}
        {draft.reference ? ` · ${draft.reference}` : ""}
      </p>
      <p className="text-sm font-medium">{t("collect.goesTo")}</p>
      <AllocationLines parts={parts} data={data} />
      <p className="text-sm font-semibold">{t("collect.leftAfter", { amount: formatRupees(after) })}</p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <Button variant="outline" onClick={onBack}>
          {t("common.back")}
        </Button>
        <Button onClick={confirm}>{t("collect.confirm")}</Button>
      </div>
    </Card>
  );
}

function Receipt({
  data,
  challan,
  receipt,
  onAnother,
}: {
  data: SchoolData;
  challan: FeeChallan;
  receipt: { payment: Payment; allocations: PaymentAllocation[] };
  onAnother: () => void;
}) {
  const t = getT();
  const { payment } = receipt;
  return (
    <Card role="status" className="flex flex-col gap-3">
      <CardTitle>{t("collect.saved", { receipt: payment.receipt_no })}</CardTitle>
      <p className="text-sm">
        {formatRupees(payment.amount_minor)} · {t(`method.${payment.method}`)} · {formatDateTime(payment.received_at)}
      </p>
      <AllocationLines parts={receipt.allocations} data={data} linked />
      <p className="text-sm font-semibold">
        {t("collect.newBalance", { amount: formatRupees(Math.max(challanBalance(data, challan.id), 0)) })} ·{" "}
        {t("fees.payableNow", { amount: formatRupees(payableMinor(data, challan.id)) })}
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button onClick={onAnother}>{t("collect.another")}</Button>
        <Link href={`/admin/fees/challans/${challan.id}`} className={buttonVariants({ variant: "outline" })}>
          {t("collect.openChallan")}
        </Link>
      </div>
    </Card>
  );
}
