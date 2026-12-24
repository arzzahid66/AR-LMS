import Link from "next/link";
import { notFound } from "next/navigation";
import { ChallanPills, FeeProblem, Line } from "@/components/fee-desk/bits";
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

export async function ApiChallanPage({ id }: { id: string }) {
  const t = getT();
  const me = await settingsUser("/admin/fees");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  if (!UUID_RE.test(id)) notFound();
  const r = await scall((c) => c.GET("/api/v1/fees/challans/{challan_id}", { params: { path: { challan_id: id } }, cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <FeeProblem result={r} />;
  const c = r.data;

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={c.challan_no} description={`${formatMonth(c.period)} · ${t("fees.due", { date: formatDate(c.due_date) })}`} back={{ href: "/admin/fees", label: t("fd.backFees") }} />
      <Card className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link href={`/admin/fees/students/${c.student_id}`} className="inline-flex min-h-11 min-w-0 items-center break-words font-semibold underline">
            {c.student_name}
          </Link>
          <ChallanPills status={c.status} overdue={c.overdue} />
        </div>
        <CardDescription>
          {c.admission_no} · {c.class_name} - {c.section_name}
        </CardDescription>
        {c.status === "void" ? (
          <p className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">{t("fd.void.note", { reason: c.void_reason ?? "" })}</p>
        ) : null}
        <dl className="flex flex-col gap-1">
          {c.items.map((i) => (
            <Line key={i.fee_head_id} label={i.description} value={formatRupees(i.amount_minor)} />
          ))}
          <Line label={t("fees.total")} value={formatRupees(c.total_minor)} strong />
          <Line label={t("fees.paidFromPayments")} value={formatRupees(c.paid_minor)} />
          <Line label={t("fees.balance")} value={formatRupees(c.balance_minor)} strong />
          {c.previous_balance_minor > 0 ? <Line label={t("fd.earlier")} value={formatRupees(c.previous_balance_minor)} /> : null}
        </dl>
      </Card>

      {can(me.permissions, "fees.manage") && c.balance_minor + c.previous_balance_minor > 0 ? (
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

      {can(me.permissions, "fees.reverse") && c.status === "unpaid" ? <ReasonForm kind="void" id={c.id} warning={t("fd.void.warning", { no: c.challan_no })} /> : null}
    </div>
  );
}
