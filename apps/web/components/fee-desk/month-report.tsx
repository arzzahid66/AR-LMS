import Link from "next/link";
import type { components } from "@fss/api-client";
import { FeeProblem } from "@/components/fee-desk/bits";
import { Empty, PrintHeading, ReportActions, ReportHeader, reportSignal } from "@/components/fee-desk/report-bits";
import { NoAccess } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { collectedPercent, query, readMonth } from "@/lib/fee-desk/report";
import { formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

export type MonthParams = { period?: string; download?: string };

function Figures({ sum }: { sum: components["schemas"]["MonthSum"] }) {
  const t = getT();
  const percent = collectedPercent(sum.collected_minor, sum.billed_minor);
  const figures = [
    [t("rep.month.students"), String(sum.students)],
    [t("rep.billed"), formatRupees(sum.billed_minor)],
    [t("rep.collected"), formatRupees(sum.collected_minor)],
    [t("rep.due"), formatRupees(sum.outstanding_minor)],
    [t("rep.month.overdue"), formatRupees(sum.overdue_minor)],
    [t("rep.month.percent"), percent === null ? t("common.none") : `${percent}%`],
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm sm:grid-cols-3 print:grid-cols-6">
      {figures.map(([label, value]) => (
        <div key={label} className="flex flex-col">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="whitespace-nowrap font-medium tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export async function MonthReportPage({ params }: { params: MonthParams }) {
  const t = getT();
  const me = await settingsUser("/admin/fees/reports/month");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  const today = await scall((c) => c.GET("/api/v1/fees/collections/today", { cache: "no-store", signal: signal() }));
  if (today.kind !== "ok") return <FeeProblem result={today} />;
  const period = readMonth(params.period, today.data.date.slice(0, 7));
  const r = await scall((c) => c.GET("/api/v1/fees/reports/month", { cache: "no-store", signal: reportSignal(), params: { query: { period } } }));
  if (r.kind !== "ok") return <FeeProblem result={r} />;
  const { sections, total } = r.data;
  const branches = new Set(sections.map((s) => s.branch_name)).size > 1;

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <ReportHeader active="month" />
      <form key={period} action="/admin/fees/reports/month" className="flex items-end gap-2 print:hidden">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium">
          {t("fees.month")}
          <input type="month" name="period" defaultValue={period} required className={fieldClass} />
        </label>
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          {t("rc.show")}
        </button>
      </form>
      <PrintHeading title={t("rep.tab.month")} detail={formatMonth(period)} />
      <ReportActions report="month" filters={{ period }} failed={params.download === "failed"} />

      {sections.length === 0 ? (
        <Empty>{t("rep.month.empty", { month: formatMonth(period) })}</Empty>
      ) : (
        <>
          <Card className="flex break-inside-avoid flex-col gap-2" data-testid="school-total">
            <CardTitle>{t("rep.month.total", { month: formatMonth(period) })}</CardTitle>
            <Figures sum={total} />
          </Card>
          <p className="text-sm text-muted-foreground print:hidden">{t("rep.month.hint")}</p>
          <ul className="flex flex-col gap-2">
            {sections.map((s) => (
              <li key={s.section_id} className="break-inside-avoid">
                <Link
                  href={`/admin/fees?${query({ period, class_id: s.class_id, section_id: s.section_id })}`}
                  className="flex flex-col gap-2 rounded-xl border bg-card p-3 hover:bg-muted print:rounded-none print:p-1"
                >
                  <span className="break-words font-semibold">
                    {s.class_name} - {s.section_name}
                    {branches ? ` · ${s.branch_name}` : ""}
                  </span>
                  <Figures sum={s} />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
