import Link from "next/link";
import type { components } from "@fss/api-client";
import { FeeProblem, Line } from "@/components/fee-desk/bits";
import { Empty, PrintHeading, ReportActions, ReportHeader, reportSignal } from "@/components/fee-desk/report-bits";
import { NoAccess } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { query, quickRanges, readPage, readRange } from "@/lib/fee-desk/report";
import { formatDate, formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { cn } from "@/lib/utils";

export type CollectionParams = { from?: string; to?: string; page?: string; download?: string };
type Sum = components["schemas"]["CollectionSum"];

/** Money given back is shown with a minus sign. */
const given = (reversedMinor: number) => formatRupees(-reversedMinor);

/** One day, method or cashier: what stayed, then how it was made up. */
function Group({ label, sum }: { label: string; sum: Sum }) {
  const t = getT();
  return (
    <li className="flex flex-col gap-1 border-t py-2 first:border-t-0">
      <p className="flex flex-wrap justify-between gap-x-3 font-medium">
        <span className="min-w-0 break-words">{label}</span>
        <span className="whitespace-nowrap tabular-nums">{formatRupees(sum.net_minor)}</span>
      </p>
      <p className="text-xs text-muted-foreground">
        {t("rep.coll.group", { collected: formatRupees(sum.received_minor), reversed: given(sum.reversed_minor) })}
      </p>
    </li>
  );
}

function Groups({ title, items }: { title: string; items: { key: string; label: string; sum: Sum }[] }) {
  return (
    <Card className="flex flex-col gap-1 break-inside-avoid">
      <section aria-label={title}>
        <CardTitle>{title}</CardTitle>
        <ul className="text-sm">
          {items.map((i) => (
            <Group key={i.key} label={i.label} sum={i.sum} />
          ))}
        </ul>
      </section>
    </Card>
  );
}

export async function CollectionReportPage({ params }: { params: CollectionParams }) {
  const t = getT();
  const me = await settingsUser("/admin/fees/reports");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  const today = await scall((c) => c.GET("/api/v1/fees/collections/today", { cache: "no-store", signal: signal() }));
  if (today.kind !== "ok") return <FeeProblem result={today} />;
  const range = readRange(params.from, params.to, today.data.date);
  const r = range.ok
    ? await scall((c) =>
        c.GET("/api/v1/fees/reports/collection", {
          cache: "no-store",
          signal: reportSignal(),
          params: { query: { from: range.from, to: range.to, page: readPage(params.page) } },
        }),
      )
    : null;
  if (r && r.kind !== "ok") return <FeeProblem result={r} />;
  const data = r?.data;
  const filters = { from: range.from, to: range.to };
  const dates = () => (range.from === range.to ? formatDate(range.from) : t("rep.coll.period", { from: formatDate(range.from), to: formatDate(range.to) }));

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <ReportHeader active="collection" />

      <div className="flex flex-col gap-3 print:hidden">
        <div className="grid grid-cols-3 gap-1">
          {quickRanges(today.data.date).map((q) => {
            const on = q.from === range.from && q.to === range.to;
            return (
              <Link
                key={q.key}
                href={`/admin/fees/reports?${query({ from: q.from, to: q.to })}`}
                aria-current={on ? "true" : undefined}
                className={cn(buttonVariants({ variant: on ? "default" : "outline" }), "h-auto min-h-11 whitespace-normal px-2 py-1 text-center leading-tight")}
              >
                {t(`rep.quick.${q.key}`)}
              </Link>
            );
          })}
        </div>
        <form key={`${range.from} ${range.to}`} action="/admin/fees/reports" className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 sm:grid-cols-3 sm:items-end">
          <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
            {t("rep.from")}
            <input type="date" name="from" defaultValue={range.from} required className={fieldClass} />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
            {t("rep.to")}
            <input type="date" name="to" defaultValue={range.to} required className={fieldClass} />
          </label>
          <button type="submit" className={cn(buttonVariants({ variant: "outline" }), "min-[400px]:col-span-2 sm:col-span-1")}>
            {t("rc.show")}
          </button>
        </form>
      </div>

      {!range.ok ? (
        <p role="alert" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
          {t(`rep.err.${range.error}`)}
        </p>
      ) : null}

      {data ? (
        <>
          <PrintHeading title={t("rep.tab.collection")} detail={dates()} />
          <ReportActions report="collection" filters={filters} failed={params.download === "failed"} />
          <Card className="flex flex-col gap-1 break-inside-avoid">
            <CardTitle>{dates()}</CardTitle>
            <dl className="flex flex-col gap-1" data-testid="report-totals">
              <Line label={t("rep.collected")} value={formatRupees(data.totals.received_minor)} />
              <Line label={t("rep.reversed")} value={given(data.totals.reversed_minor)} />
              <Line label={t("rep.net")} value={formatRupees(data.totals.net_minor)} strong />
              <Line label={t("rep.netCash")} value={formatRupees(data.totals.cash_minor)} />
              <Line label={t("rep.netBank")} value={formatRupees(data.totals.bank_minor)} />
            </dl>
            <p className="text-sm text-muted-foreground">
              {t("fd.today.counts", { payments: String(data.totals.payment_count), reversals: String(data.totals.reversal_count) })}
            </p>
          </Card>

          {data.total_lines === 0 ? (
            <Empty>{t("rep.coll.empty")}</Empty>
          ) : (
            <>
              <Groups title={t("rep.coll.byDay")} items={data.by_day.map((d) => ({ key: d.date, label: formatDate(d.date), sum: d }))} />
              <Groups title={t("rep.coll.byMethod")} items={data.by_method.map((m) => ({ key: m.method, label: t(m.method === "cash" ? "fd.method.cash" : "fd.method.bank"), sum: m }))} />
              <Groups title={t("rep.coll.byCashier")} items={data.by_cashier.map((c) => ({ key: c.cashier_id, label: c.cashier_name, sum: c }))} />
              <Lines data={data} filters={filters} />
            </>
          )}
        </>
      ) : null}
    </div>
  );
}

function Lines({ data, filters }: { data: components["schemas"]["CollectionReport"]; filters: { from: string; to: string } }) {
  const t = getT();
  const pages = Math.max(Math.ceil(data.total_lines / data.page_size), 1);
  const first = (data.page - 1) * data.page_size;
  const href = (page: number) => `/admin/fees/reports?${query({ ...filters, page: String(page) })}`;
  return (
    <section aria-label={t("rep.coll.lines")} className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">{t("rep.coll.lines")}</h2>
      <p className="text-sm text-muted-foreground">
        {data.lines.length > 0
          ? t("rep.coll.shown", { from: String(first + 1), to: String(first + data.lines.length), total: String(data.total_lines) })
          : t("rep.coll.noPage")}
        {pages > 1 ? <span className="hidden print:inline"> {t("rep.coll.printNote")}</span> : null}
      </p>
      <ul className="flex flex-col gap-2 print:gap-0">
        {data.lines.map((l) => (
          <li key={l.payment_id} className="break-inside-avoid">
            <Link href={`/admin/fees/receipts/${l.payment_id}`} className="flex min-h-11 flex-col gap-1 rounded-xl border bg-card p-3 text-sm hover:bg-muted print:rounded-none print:border-0 print:border-b print:p-1">
              <span className="flex flex-wrap items-center justify-between gap-x-3">
                <span className="min-w-0 break-all font-semibold">
                  {l.receipt_no} · {t(l.reverses_payment_id ? "rep.reversed" : "rep.collected")}
                </span>
                <span className="whitespace-nowrap font-semibold tabular-nums">{formatRupees(l.amount_minor)}</span>
              </span>
              <span className="break-words">
                {l.student_name} · {l.admission_no}
              </span>
              <span className="break-words text-xs text-muted-foreground">
                {formatDateTime(l.received_at)} · {t(l.method === "cash" ? "fd.method.cash" : "fd.method.bank")}
                {l.reference ? ` ${l.reference}` : ""} · {l.cashier_name}
              </span>
              {l.reverses_receipt_no ? <span className="break-words text-xs">{t("fees.reversalOf", { receipt: l.reverses_receipt_no, reason: l.reason ?? "" })}</span> : null}
            </Link>
          </li>
        ))}
      </ul>
      {pages > 1 ? (
        <nav aria-label={t("rep.coll.lines")} className="flex items-center justify-between gap-2 text-sm print:hidden">
          {data.page > 1 ? (
            <Link href={href(Math.min(data.page - 1, pages))} className={buttonVariants({ variant: "outline" })}>
              {t("acd.students.prev")}
            </Link>
          ) : (
            <span />
          )}
          <span>{t("acd.students.page", { page: String(data.page), pages: String(pages) })}</span>
          {data.page < pages ? (
            <Link href={href(data.page + 1)} className={buttonVariants({ variant: "outline" })}>
              {t("acd.students.next")}
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </section>
  );
}
