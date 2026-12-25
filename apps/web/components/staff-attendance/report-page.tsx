import Link from "next/link";
import { AttendanceProblem, STATUS_TONE, StatusChips } from "@/components/roll-call/bits";
import { NoAccess } from "@/components/school/bits";
import { BranchField, NoBranch, StaffHeader } from "@/components/staff-attendance/header";
import { StaffViewTabs } from "@/components/staff-attendance/tabs";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { formatDate, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { STATUSES, isoMonth } from "@/lib/roll-call/sheet";
import { scall } from "@/lib/school/api";
import { pickBranch, staffAccess, staffBranches } from "@/lib/staff-attendance/access";
import { duration } from "@/lib/staff-attendance/format";
import { cn } from "@/lib/utils";

export type ReportParams = { branch_id?: string; month?: string; only_absent_late?: string; download?: string };

/** API mode: a branch's staff month. Per person: totals, a day grid that fits a phone, and a link to the detail. */
export async function StaffReportPage({ params }: { params: ReportParams }) {
  const t = getT();
  const { me, allowed } = await staffAccess("/admin/attendance/staff/report");
  if (!allowed) return <NoAccess />;
  const branches = await staffBranches(me);
  const branch = pickBranch(branches, params.branch_id);
  const header = <StaffHeader permissions={me.permissions} />;
  if (!branch) {
    return (
      <>
        {header}
        <NoBranch />
      </>
    );
  }
  const month = isoMonth(params.month);
  const only = params.only_absent_late === "true";
  const report = await scall((c) =>
    c.GET("/api/v1/attendance/staff/report", {
      params: { query: { branch_id: branch.id, month, only_absent_late: only || undefined } },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    }),
  );
  if (report.kind !== "ok") {
    return (
      <>
        {header}
        <AttendanceProblem result={report} back={{ href: `/admin/attendance/staff/report?branch_id=${branch.id}`, label: t("sta.thisMonth") }} />
      </>
    );
  }
  const { staff, marked_dates, today } = report.data;
  const shown = report.data.month;
  const filter = only ? "&only_absent_late=true" : "";
  const detail = (id: string) => `/admin/attendance/staff/${id}?month=${shown}&branch_id=${branch.id}${filter}`;
  const people = staff.map((s) => ({
    ...s,
    markers: [...new Set(Object.values(s.days).map((d) => d.marked_by_name))].sort(),
    self: Object.values(s.days).filter((d) => d.self_marked).length,
  }));
  const markedText = (p: (typeof people)[number]) =>
    p.markers.length > 0 ? [t("sta.markedBy", { name: p.markers.join(", ") }), p.self > 0 ? t("sta.selfDays", { count: String(p.self) }) : ""].filter(Boolean).join(" · ") : "";

  return (
    <div className="flex max-w-3xl flex-col gap-3 md:max-w-5xl">
      {header}
      <StaffViewTabs active="report" branchId={branch.id} month={shown} />
      <form key={`${branch.id}-${shown}-${only}`} action="/admin/attendance/staff/report" className="flex flex-col gap-2">
        <BranchField branches={branches} value={branch.id} />
        <div className="flex items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium md:max-w-56">
            {t("rc.report.month")}
            <input type="month" name="month" defaultValue={shown} max={today.slice(0, 7)} required className={fieldClass} />
          </label>
          <button type="submit" className={buttonVariants({ variant: "outline" })}>
            {t("rc.show")}
          </button>
        </div>
        <label className="flex min-h-11 items-center gap-3 self-start text-sm font-medium">
          <input type="checkbox" name="only_absent_late" value="true" defaultChecked={only} className="size-5" />
          {t("sta.onlyAbsentLate")}
        </label>
      </form>
      <h2 className="font-semibold">{t("rc.report.title", { month: formatMonth(shown) })}</h2>
      {params.download === "failed" ? (
        <p role="alert" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
          {t("rep.downloadFailed")}
        </p>
      ) : null}
      {/* a plain <a>: no prefetch of a file */}
      <a href={`/admin/attendance/staff/report/download?branch_id=${branch.id}&month=${shown}${filter}`} className={buttonVariants({ variant: "outline", className: "self-start" })}>
        {t("rep.download")}
      </a>
      <p className="text-sm text-muted-foreground">{marked_dates.length === 0 ? t("rc.report.none") : t("rc.report.days", { count: String(marked_dates.length) })}</p>
      {staff.length === 0 && only ? (
        <Card className="flex flex-col items-start gap-3">
          <CardDescription>{t("sta.noneAbsentLate", { month: formatMonth(shown) })}</CardDescription>
          <Link href={`/admin/attendance/staff/report?branch_id=${branch.id}&month=${shown}`} className={buttonVariants({ variant: "outline" })}>
            {t("sta.showEveryone")}
          </Link>
        </Card>
      ) : staff.length === 0 ? (
        <Card>
          <CardDescription>{t("sta.empty")}</CardDescription>
        </Card>
      ) : (
        <>
        <ul className="flex flex-col gap-2 md:hidden">
          {people.map((s) => {
            return (
              <li key={s.staff_id} data-testid="staff-report-row" className="flex flex-col gap-2 rounded-xl border bg-card p-3">
                <div>
                  <p className="break-words font-semibold">{s.name}</p>
                  <p className="break-words text-xs text-muted-foreground">
                    {[s.employee_no, s.designation, s.active ? null : t("acd.status.inactive")].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <StatusChips counts={s.totals} />
                <p className="text-sm">
                  {t("sta.totals", { unmarked: String(s.totals.unmarked), late: duration(t, s.totals.late_minutes) })}
                </p>
                {markedText(s) ? <p className="break-words text-xs text-muted-foreground">{markedText(s)}</p> : null}
                {marked_dates.length > 0 ? (
                  <details>
                    <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium underline">{t("rc.report.byDay")}</summary>
                    <ul className="grid grid-cols-5 gap-1 sm:grid-cols-7">
                      {marked_dates.map((d) => {
                        const day = s.days[d];
                        const none = s.unmarked_dates.includes(d) ? t("rc.notMarked") : t("sta.notCounted");
                        return (
                          <li
                            key={d}
                            aria-label={`${formatDate(d)}: ${day ? t(`rc.status.${day.status}`) : none}`}
                            className={cn("flex flex-col items-center rounded-md border py-1 text-sm", day && STATUS_TONE[day.status])}
                          >
                            <span aria-hidden="true" className="text-xs tabular-nums">
                              {Number(d.slice(8))}
                            </span>
                            <span aria-hidden="true" className="font-semibold">
                              {day ? t(`rc.short.${day.status}`) : "–"}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                ) : null}
                <Link href={detail(s.staff_id)} className="inline-flex min-h-11 items-center self-start text-sm font-medium underline">
                  {t("sta.openMember")}
                  <span className="sr-only">: {s.name}</span>
                </Link>
              </li>
            );
          })}
        </ul>
        <div className="hidden overflow-x-auto rounded-xl border bg-card md:block">
          <table className="w-full text-sm">
            <thead className="bg-muted">
              <tr>
                <th scope="col" className="w-full px-3 py-2 text-start font-medium">
                  {t("sta.col.name")}
                </th>
                {STATUSES.map((status) => (
                  // Short letters until lg: beside the side menu a tablet has no room for the words.
                  <th key={status} scope="col" title={t(`rc.status.${status}`)} className="px-1 py-2 text-end font-medium lg:px-2">
                    <span className="sr-only lg:not-sr-only">{t(`rc.status.${status}`)}</span>
                    <span aria-hidden="true" className="lg:hidden">
                      {t(`rc.short.${status}`)}
                    </span>
                  </th>
                ))}
                <th scope="col" className="px-1 py-2 text-end font-medium lg:px-2">
                  {t("rc.notMarked")}
                </th>
                <th scope="col" className="px-2 py-2 text-end font-medium lg:px-3">
                  {t("sta.col.late")}
                </th>
              </tr>
            </thead>
            <tbody>
              {people.map((s) => (
                <tr key={s.staff_id} className="border-t align-top">
                  <th scope="row" className="px-3 py-1 text-start font-normal [overflow-wrap:anywhere]">
                    <Link href={detail(s.staff_id)} className="flex min-h-11 min-w-32 items-center font-medium underline">
                      {s.name}
                    </Link>
                    <span className="block break-words text-xs text-muted-foreground">
                      {[s.employee_no, s.designation, s.active ? null : t("acd.status.inactive")].filter(Boolean).join(" · ")}
                    </span>
                    {markedText(s) ? <span className="block break-words text-xs text-muted-foreground">{markedText(s)}</span> : null}
                  </th>
                  {STATUSES.map((status) => (
                    <td key={status} className="px-1 py-3 text-end tabular-nums lg:px-2">
                      {s.totals[status]}
                    </td>
                  ))}
                  <td className="px-1 py-3 text-end tabular-nums lg:px-2">{s.totals.unmarked}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-end tabular-nums lg:px-3">{duration(t, s.totals.late_minutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}
