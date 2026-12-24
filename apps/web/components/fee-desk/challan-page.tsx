import Link from "next/link";
import { notFound } from "next/navigation";
import { ChallanPills, FeeProblem, Line } from "@/components/fee-desk/bits";
import { PdfButton } from "@/components/fee-desk/pdf-button";
import { PrintButton } from "@/components/fee-desk/print-button";
import { ReasonForm } from "@/components/fee-desk/reason-form";
import { NoAccess, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { formatDate, formatDateTime, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { getCurrentTenant } from "@/lib/tenant";

/** One challan; the card prints as the school's challan slip. */
export async function ApiChallanPage({ id }: { id: string }) {
  const t = getT();
  const me = await settingsUser("/admin/fees");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  if (!UUID_RE.test(id)) notFound();
  const r = await scall((c) => c.GET("/api/v1/fees/challans/{challan_id}", { params: { path: { challan_id: id } }, cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <FeeProblem result={r} />;
  const c = r.data;
  const school = await getCurrentTenant();
  const isVoid = c.status === "void";
  const nothingToPay = !isVoid && c.total_minor === 0;
  // The stored previous lines are a snapshot; what is owed now is always the live figure.
  const atIssue = c.previous_balances.reduce((sum, p) => sum + p.balance_minor, 0);
  const hasEarlier = c.previous_balances.length > 0 || c.previous_balance_minor > 0;
  const voidable = c.status === "unpaid" || (c.status === "paid" && c.total_minor === 0);

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <div className="print:hidden">
        <PageHeader title={c.challan_no} description={`${formatMonth(c.period)} · ${t("fees.due", { date: formatDate(c.due_date) })}`} back={{ href: "/admin/fees", label: t("fd.backFees") }} />
      </div>
      <Card role="article" aria-label={t("fd.challan.title")} className="flex flex-col gap-2 print:border-0 print:p-0 print:shadow-none">
        <header className="hidden items-center gap-3 border-b pb-3 print:flex">
          {school.branding.logo_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- small school logo from branding
            <img src={school.branding.logo_url} alt="" width={48} height={48} className="size-12 shrink-0 rounded-md" />
          ) : null}
          <div className="min-w-0">
            <p className="break-words text-lg font-semibold leading-tight">{school.tenant.name}</p>
            <p className="text-sm">
              {t("fd.challan.title")} {c.challan_no}
            </p>
            <p className="text-sm">
              {formatMonth(c.period)} · {t("fees.due", { date: formatDate(c.due_date) })}
            </p>
          </div>
        </header>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link href={`/admin/fees/students/${c.student_id}`} className="inline-flex min-h-11 min-w-0 items-center break-words font-semibold underline print:no-underline">
            {c.student_name}
          </Link>
          <span className="print:hidden">
            <ChallanPills status={c.status} overdue={c.overdue} total_minor={c.total_minor} />
          </span>
        </div>
        <CardDescription>
          {c.admission_no} · {c.class_name} - {c.section_name}
        </CardDescription>
        {isVoid ? <p className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">{t("fd.void.note", { reason: c.void_reason ?? "" })}</p> : null}
        {nothingToPay ? (
          <p className="rounded-md bg-muted px-3 py-2 font-semibold">
            {t(c.previous_balance_minor > 0 ? "fd.challan.nothingThisMonth" : "fd.challan.nothing")}
          </p>
        ) : null}
        <dl className="flex flex-col gap-1">
          {c.items.map((i) => (
            <Line
              key={`${i.fee_head_id}:${i.adjustment_id ?? ""}`}
              label={i.adjustment_id ? t("fd.challan.discount", { head: i.description }) : i.description}
              value={formatRupees(i.amount_minor)}
            />
          ))}
          <Line label={t("fd.challan.monthTotal")} value={formatRupees(c.total_minor)} strong />
        </dl>
        {c.previous_balances.length > 0 ? (
          <div className="flex flex-col gap-1 border-t pt-2">
            <p className="text-sm font-semibold">{t("fd.challan.previousTitle")}</p>
            <dl className="flex flex-col gap-1">
              {c.previous_balances.map((p) => (
                <Line key={p.challan_id} label={`${formatMonth(p.period)} (${p.challan_no})`} value={formatRupees(p.balance_minor)} />
              ))}
            </dl>
          </div>
        ) : null}
        <div className="flex flex-col gap-1 border-t pt-2">
          <p className="text-sm font-semibold">{t("fd.challan.today")}</p>
          <dl className="flex flex-col gap-1">
            <Line label={t("fees.paidFromPayments")} value={formatRupees(c.paid_minor)} />
            <Line label={t("fees.balance")} value={formatRupees(c.balance_minor)} strong />
            {hasEarlier ? <Line label={t("fd.challan.earlierNow")} value={formatRupees(c.previous_balance_minor)} /> : null}
            {hasEarlier && !isVoid ? <Line label={t("fd.challan.payable")} value={formatRupees(c.balance_minor + c.previous_balance_minor)} strong /> : null}
          </dl>
          {hasEarlier && c.previous_balance_minor !== atIssue ? <p className="text-sm">{t("fd.challan.changed")}</p> : null}
        </div>
      </Card>

      <div className="flex flex-col gap-4 print:hidden">
        {/* Void, paid and nothing-to-pay challans download too: the PDF says so. */}
        <PdfButton key={c.id} target={{ kind: "challan", challan_id: c.id }} label={t("pdf.challan")} />
        {isVoid ? null : <PrintButton label={t("fd.challan.print")} />}
        {can(me.permissions, "fees.manage") && !nothingToPay && c.balance_minor + c.previous_balance_minor > 0 ? (
          <Link href={`/admin/fees/collect?student=${c.student_id}`} className={buttonVariants()}>
            {t("fees.collect")}
          </Link>
        ) : null}

        <Card className="flex flex-col gap-2">
          <CardTitle>{t("fees.payments")}</CardTitle>
          {c.payments.length === 0 ? (
            <CardDescription>{t("fees.noPayments")}</CardDescription>
          ) : (
            <ul className="divide-y">
              {c.payments.map((p) => (
                <li key={p.payment_id}>
                  <Link href={`/admin/fees/receipts/${p.payment_id}`} className="flex min-h-11 items-center justify-between gap-2 py-1 text-sm underline">
                    <span className="min-w-0 break-words">
                      {p.receipt_no} · {formatDateTime(p.received_at)}
                      {p.reverses_payment_id ? ` · ${t("fd.reversalEntry")}` : ""}
                    </span>
                    <span className="shrink-0 tabular-nums">{formatRupees(p.amount_minor)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {can(me.permissions, "fees.reverse") && voidable ? <ReasonForm kind="void" id={c.id} warning={t("fd.void.warning", { no: c.challan_no })} /> : null}
      </div>
    </div>
  );
}
