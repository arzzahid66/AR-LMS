import Link from "next/link";
import { notFound } from "next/navigation";
import { FeeProblem, Line, rupees } from "@/components/fee-desk/bits";
import { PrintButton } from "@/components/fee-desk/print-button";
import { ReasonForm } from "@/components/fee-desk/reason-form";
import { NoAccess, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { paidBefore } from "@/lib/fee-desk/receipt";
import { formatDateTime, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { getCurrentTenant } from "@/lib/tenant";

/** A printable receipt in the school's branding. Read fresh each time, so a later reversal shows. */
export async function ApiReceiptPage({ paymentId, repeat }: { paymentId: string; repeat: boolean }) {
  const t = getT();
  const me = await settingsUser("/admin/fees");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  if (!UUID_RE.test(paymentId)) notFound();
  const r = await scall((c) => c.GET("/api/v1/fees/payments/{payment_id}", { params: { path: { payment_id: paymentId } }, cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <FeeProblem result={r} />;
  const p = r.data;
  const school = await getCurrentTenant();
  const reversal = p.reverses_payment_id !== null;
  // Discounts and earlier payments of each month paid for. The receipt stays complete without them.
  const months = new Map(
    await Promise.all(
      p.allocations.map(async (a) => {
        const d = await scall((c) => c.GET("/api/v1/fees/challans/{challan_id}", { params: { path: { challan_id: a.challan_id } }, cache: "no-store", signal: signal() }));
        if (d.kind !== "ok") return [a.challan_id, null] as const;
        const lines = d.data.items.filter((i) => i.adjustment_id);
        const earlier = paidBefore(d.data.payments, p.id);
        return [a.challan_id, lines.length > 0 || earlier !== 0 ? { lines, earlier, total: d.data.total_minor } : null] as const;
      }),
    ),
  );

  return (
    <div className="flex max-w-md flex-col gap-4">
      <div className="print:hidden">
        <PageHeader title={t("fd.receipt.title")} back={{ href: `/admin/fees/students/${p.student_id}`, label: t("fd.receipt.history") }} />
        {repeat ? (
          <p role="status" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
            {t("fd.receipt.repeat")}
          </p>
        ) : null}
      </div>

      <article aria-label={t("fd.receipt.title")} className="flex flex-col gap-3 rounded-xl border bg-card p-4 print:border-0 print:p-0">
        {p.reversed_by_payment_id ? (
          <div role="alert" className="rounded-md border-2 border-danger-foreground bg-danger p-3 text-danger-foreground">
            <p className="text-lg font-bold">{t("fd.receipt.reversed")}</p>
            <p className="text-sm">{t("fd.receipt.reversedHint", { receipt: p.reversed_by_receipt_no ?? "" })}</p>
            <Link href={`/admin/fees/receipts/${p.reversed_by_payment_id}`} className="inline-flex min-h-11 items-center text-sm font-medium underline print:hidden">
              {t("fd.receipt.openReversal")}
            </Link>
          </div>
        ) : null}
        <header className="flex items-center gap-3 border-b pb-3">
          {school.branding.logo_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- small school logo from branding
            <img src={school.branding.logo_url} alt="" width={48} height={48} className="size-12 shrink-0 rounded-md" />
          ) : null}
          <div className="min-w-0">
            <p className="break-words text-lg font-semibold leading-tight">{school.tenant.name}</p>
            <p className="text-sm text-muted-foreground">{reversal ? t("fd.receipt.reversalTitle") : t("fd.receipt.title")}</p>
          </div>
        </header>
        <dl className="flex flex-col gap-1">
          <Line label={t("fd.receipt.no")} value={p.receipt_no} />
          <Line label={t("fd.receipt.date")} value={formatDateTime(p.received_at)} />
          <Line label={t("fees.col.student")} value={p.student_name} />
          <Line label={t("acd.detail.admissionNo")} value={p.admission_no} />
          {p.class_name ? <Line label={t("fees.class")} value={`${p.class_name} - ${p.section_name}`} /> : null}
          <Line label={t("collect.method")} value={t(`fd.method.${p.method}`)} />
          {p.reference ? <Line label={t("collect.reference")} value={p.reference} /> : null}
          <Line label={t("fd.receipt.by")} value={p.received_by_name} />
        </dl>
        {reversal ? <p className="break-words text-sm">{t("fees.reversalOf", { receipt: p.reverses_receipt_no ?? "", reason: p.reason ?? "" })}</p> : null}
        <div className="flex flex-col gap-2 border-t pt-3">
          {p.allocations.map((a) => {
            const m = months.get(a.challan_id);
            const month = `${formatMonth(a.period)} (${a.challan_no})`;
            if (!m)
              return (
                <dl key={a.challan_id}>
                  <Line label={month} value={formatRupees(a.amount_minor)} />
                </dl>
              );
            // A month with a discount or an earlier payment reads as a sum: total, paid earlier, paid now.
            return (
              <section key={a.challan_id} aria-label={month} className="flex flex-col gap-1">
                <p className="text-sm font-semibold">{month}</p>
                <dl className="flex flex-col gap-1">
                  {m.lines.map((l) => (
                    <Line key={l.adjustment_id} label={t("fd.challan.discount", { head: l.description })} value={formatRupees(l.amount_minor)} />
                  ))}
                  <Line label={t(m.lines.length > 0 ? "fd.receipt.monthTotal" : "fd.receipt.monthTotalPlain")} value={formatRupees(m.total)} />
                  {m.earlier !== 0 ? <Line label={t("fd.receipt.paidEarlier")} value={formatRupees(m.earlier)} /> : null}
                  <Line label={t(reversal ? "fd.receipt.reversedNow" : "fd.receipt.paidNow")} value={formatRupees(a.amount_minor)} />
                </dl>
              </section>
            );
          })}
        </div>
        <dl className="flex flex-col gap-1">
          <Line label={reversal ? t("fd.receipt.amountReversed") : t("fd.receipt.amount")} value={formatRupees(p.amount_minor)} strong />
        </dl>
        <dl className="flex flex-col gap-1 border-t pt-3">
          <Line label={t("fd.receipt.outstanding")} value={formatRupees(p.outstanding_minor)} />
          {p.earlier_unpaid_minor > 0 ? <Line label={t("fd.earlier")} value={formatRupees(p.earlier_unpaid_minor)} /> : null}
        </dl>
      </article>

      <div className="flex flex-col gap-2 print:hidden">
        <PrintButton />
        {can(me.permissions, "fees.manage") ? (
          <Link href="/admin/fees/collect" className={buttonVariants({ variant: "outline" })}>
            {t("fd.receipt.next")}
          </Link>
        ) : null}
        {p.can_reverse && can(me.permissions, "fees.reverse") ? (
          <div className="mt-6 flex flex-col">
            <ReasonForm kind="reverse" id={p.id} warning={t("fees.reverseWarning", { receipt: p.receipt_no, amount: rupees(p.amount_minor) })} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
