import Link from "next/link";
import type { components } from "@fss/api-client";
import { FeeProblem, Line, rupees } from "@/components/fee-desk/bits";
import { Empty, PrintHeading, ReportActions, ReportHeader, reportSignal } from "@/components/fee-desk/report-bits";
import { NoAccess } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { cn } from "@/lib/utils";

export type FeeListParams = { class_id?: string; session_id?: string; download?: string };
type FeeList = components["schemas"]["FeeList"];
type Cell = components["schemas"]["FeeCell"];
type Amounts = components["schemas"]["Amounts"];

export async function FeeListReportPage({ params }: { params: FeeListParams }) {
  const t = getT();
  const me = await settingsUser("/admin/fees/reports/fee-list");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  const class_id = UUID_RE.test(params.class_id ?? "") ? params.class_id : undefined;
  const session_id = UUID_RE.test(params.session_id ?? "") ? params.session_id : undefined;
  const get = { cache: "no-store" as const, signal: signal() };
  const [classes, sessions] = await Promise.all([
    scall((c) => c.GET("/api/v1/fees/structures", get)),
    // Without sessions.view there is no picker: the current session is used.
    can(me.permissions, "sessions.view") ? scall((c) => c.GET("/api/v1/academic-sessions", get)) : null,
  ]);
  if (classes.kind !== "ok") return <FeeProblem result={classes} />;
  // Two branches may both have a "Grade 1".
  const names = classes.data.map((c) => c.class_name);
  const branches = new Set(names).size < names.length ? await scall((c) => c.GET("/api/v1/branches", get)) : null;
  const branchName = (id: string) => (branches?.kind === "ok" ? branches.data.find((b) => b.id === id)?.name : undefined);
  const r = class_id
    ? await scall((c) => c.GET("/api/v1/fees/reports/fee-list", { cache: "no-store", signal: reportSignal(), params: { query: { class_id, session_id } } }))
    : null;
  if (r && r.kind !== "ok") return <FeeProblem result={r} />;
  const data = r?.data;
  const current = sessions?.kind === "ok" ? sessions.data.find((s) => s.is_current)?.id : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {data ? <style>{"@page { size: A4 landscape; margin: 10mm; }"}</style> : null}
      <ReportHeader active="fee-list" />
      <form key={`${class_id} ${session_id}`} action="/admin/fees/reports/fee-list" className="grid gap-3 sm:max-w-2xl sm:grid-cols-3 sm:items-end print:hidden">
        <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
          {t("fees.class")}
          <select name="class_id" required defaultValue={class_id ?? ""} className={fieldClass}>
            <option value="">{t("rep.list.chooseClass")}</option>
            {classes.data.map((c) => (
              <option key={c.class_id} value={c.class_id}>
                {branchName(c.branch_id) ? `${c.class_name} · ${branchName(c.branch_id)}` : c.class_name}
              </option>
            ))}
          </select>
        </label>
        {sessions?.kind === "ok" && sessions.data.length > 0 ? (
          <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
            {t("rep.list.session")}
            <select name="session_id" defaultValue={session_id ?? current} className={fieldClass}>
              {sessions.data.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          {t("rc.show")}
        </button>
      </form>

      {!data ? <Empty>{t("rep.list.start")}</Empty> : <Result data={data} filters={{ class_id, session_id }} failed={params.download === "failed"} />}
    </div>
  );
}

function Totals({ sum }: { sum: Amounts }) {
  const t = getT();
  return (
    <dl className="flex flex-col gap-1">
      <Line label={t("rep.billed")} value={formatRupees(sum.billed_minor)} />
      <Line label={t("rep.collected")} value={formatRupees(sum.paid_minor)} />
      <Line label={t("rep.due")} value={formatRupees(sum.balance_minor)} strong />
    </dl>
  );
}

/** The same three amounts inside the table: small enough for paper, the amount drops under its label when narrow. */
function CellTotals({ sum }: { sum: Amounts }) {
  const t = getT();
  const rows = [
    [t("rep.billed"), sum.billed_minor],
    [t("rep.collected"), sum.paid_minor],
    [t("rep.due"), sum.balance_minor],
  ] as const;
  return (
    <dl className="flex flex-col gap-0.5">
      {rows.map(([label, minor]) => (
        <div key={label} className="flex flex-wrap justify-between gap-x-2">
          <dt>{label}</dt>
          <dd className="whitespace-nowrap font-medium tabular-nums">{formatRupees(minor)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The status in words (never colour alone) and the money of one month. */
function CellText({ cell }: { cell: Cell }) {
  const t = getT();
  const nothing = cell.status === "paid" && cell.billed_minor === 0;
  return (
    <>
      <span className="font-semibold">
        {nothing ? t("fd.status.nothing") : t(`fd.status.${cell.status}`)}
        {cell.overdue ? `, ${t("fd.overdue")}` : ""}
      </span>
      {cell.status === "paid" ? (
        <span className="whitespace-nowrap tabular-nums">{formatRupees(cell.paid_minor)}</span>
      ) : (
        <>
          <span className="whitespace-nowrap tabular-nums print:whitespace-normal">{t("rep.list.due", { amount: rupees(cell.balance_minor) })}</span>
          <span className="whitespace-nowrap text-muted-foreground tabular-nums print:whitespace-normal">{t("rep.list.of", { amount: rupees(cell.billed_minor) })}</span>
        </>
      )}
    </>
  );
}

// One table: on a phone every row is a card and every billed month a line; from 768px (and on paper) it is
// a table with the student column staying in place while the months scroll.
const sticky = "md:sticky md:start-0 md:z-10 md:bg-card md:border-e print:static";
const td = "md:table-cell md:border-t md:p-2 md:align-top print:table-cell print:border-t print:px-px print:py-0.5";
const tr = "block rounded-xl border bg-card p-3 md:table-row md:p-0 print:table-row print:p-0";

function Result({ data, filters, failed }: { data: FeeList; filters: { class_id?: string; session_id?: string }; failed: boolean }) {
  const t = getT();
  const title = `${data.class_name} · ${data.session_name} · ${data.branch_name}`;
  return (
    <>
      <PrintHeading title={t("rep.tab.fee-list")} detail={title} />
      <div className="sm:max-w-2xl">
        <ReportActions report="fee-list" filters={filters} failed={failed} />
      </div>
      {data.rows.length === 0 ? (
        <Empty>{t("rep.list.empty")}</Empty>
      ) : (
        <>
          <Card className="flex break-inside-avoid flex-col gap-1 sm:max-w-2xl" data-testid="list-total">
            <CardTitle>{title}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("rep.list.count", { count: String(data.rows.length) })}</p>
            <Totals sum={data.total} />
          </Card>
          {/* relative: screen-reader-only text (absolute) is clipped by this box and never widens the page. */}
          <div className="relative md:max-h-[75vh] md:overflow-auto md:rounded-xl md:border md:bg-card print:max-h-none print:overflow-visible print:border-0">
            <table className="block w-full text-sm md:table md:border-separate md:border-spacing-0 print:table print:border-collapse print:text-[8px]">
              <caption className="sr-only">{title}</caption>
              <thead className="hidden md:table-header-group print:table-header-group">
                <tr>
                  <th scope="col" className="bg-card p-2 text-start md:sticky md:start-0 md:top-0 md:z-20 md:border-e print:static print:p-1">
                    {t("fees.col.student")}
                  </th>
                  {data.months.map((m) => (
                    <th key={m} scope="col" className="whitespace-nowrap bg-card p-2 text-start md:sticky md:top-0 print:static print:whitespace-normal print:px-px print:py-0.5">
                      {formatMonth(m)}
                    </th>
                  ))}
                  <th scope="col" className="bg-card p-2 text-start md:sticky md:top-0 print:static print:p-1">
                    {t("fees.total")}
                  </th>
                </tr>
              </thead>
              <tbody className="flex flex-col gap-2 md:table-row-group print:table-row-group">
                {data.rows.map((row) => (
                  <tr key={row.student_id} className={cn(tr, "print:break-inside-avoid")}>
                    <th scope="row" className={cn("block text-start font-normal", td, sticky)}>
                      <Link href={`/admin/fees/students/${row.student_id}`} className="inline-flex min-h-11 items-center break-words font-semibold underline md:w-40 print:min-h-0 print:w-auto">
                        {row.name}
                      </Link>
                      <span className="block break-words text-xs text-muted-foreground print:text-[8px]">
                        {row.admission_no} · {row.section_name}
                        {row.student_status === "active" ? "" : ` · ${t("rep.list.left")}`}
                      </span>
                    </th>
                    {row.cells.map((cell, i) => (
                      <td key={data.months[i]} className={cn(td, cell ? "block border-t" : "hidden")}>
                        {cell ? (
                          <Link
                            href={`/admin/fees/challans/${cell.challan_id}`}
                            className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-1 hover:bg-muted md:flex-col md:items-start md:justify-start print:min-h-0 print:flex-col print:items-start print:py-0"
                          >
                            <span className="w-full text-xs text-muted-foreground md:hidden print:hidden">{formatMonth(data.months[i]!)}</span>
                            <CellText cell={cell} />
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">
                            <span aria-hidden>-</span>
                            <span className="sr-only">{t("rep.list.notBilled")}</span>
                          </span>
                        )}
                      </td>
                    ))}
                    <td className={cn("block border-t pt-2", td)}>
                      <div className="md:min-w-36 print:min-w-0">
                        {row.total.billed_minor === 0 && row.cells.every((c) => c === null) ? <span className="text-muted-foreground">{t("rep.list.notBilled")}</span> : <CellTotals sum={row.total} />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="mt-2 block md:table-footer-group print:table-row-group">
                <tr className={tr} data-testid="month-totals">
                  <th scope="row" className={cn("block text-start font-semibold", td, sticky)}>
                    {t("rep.list.monthTotals")}
                  </th>
                  {data.month_totals.map((sum, i) => (
                    <td key={data.months[i]} className={cn(td, sum.billed_minor > 0 ? "block border-t py-1" : "hidden")}>
                      <span className="block text-xs font-medium md:hidden print:hidden">{formatMonth(data.months[i]!)}</span>
                      {sum.billed_minor > 0 ? <CellTotals sum={sum} /> : <span className="text-muted-foreground">-</span>}
                    </td>
                  ))}
                  <td className={cn("block border-t pt-2", td)}>
                    <span className="block text-xs font-medium md:hidden print:hidden">{t("fees.total")}</span>
                    <CellTotals sum={data.total} />
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </>
  );
}
