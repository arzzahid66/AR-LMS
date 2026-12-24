import { notFound } from "next/navigation";
import { AttendanceProblem, STATUS_TONE, StatusChips } from "@/components/roll-call/bits";
import { sectionName } from "@/components/roll-call/section-card";
import { NoAccess, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { formatDate, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { isoMonth } from "@/lib/roll-call/sheet";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { cn } from "@/lib/utils";

/** API mode: one section's month. Per student: totals, and a day-by-day grid that fits a phone. */
export async function ApiReportPage({ sectionId, month }: { sectionId: string; month?: string }) {
  const t = getT();
  const me = await settingsUser("/admin/attendance");
  if (!can(me.permissions, "attendance.view")) return <NoAccess />;
  if (!UUID_RE.test(sectionId)) notFound();
  const report = await scall((c) =>
    c.GET("/api/v1/attendance/sections/{section_id}/report", {
      params: { path: { section_id: sectionId }, query: { month: isoMonth(month) } },
      cache: "no-store",
      signal: signal(),
    }),
  );
  const back = { href: "/admin/attendance", label: t("rc.backDay") };
  if (report.kind !== "ok") return <AttendanceProblem result={report} back={back} />;
  const { students, marked_dates, today } = report.data;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={sectionName(report.data)} description={t("rc.report.title", { month: formatMonth(report.data.month) })} back={back} />
      <form key={report.data.month} className="flex items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium md:max-w-56">
          {t("rc.report.month")}
          <input type="month" name="month" defaultValue={report.data.month} max={today.slice(0, 7)} required className={fieldClass} />
        </label>
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          {t("rc.show")}
        </button>
      </form>
      <p className="text-sm text-muted-foreground">
        {marked_dates.length === 0 ? t("rc.report.none") : t("rc.report.days", { count: String(marked_dates.length) })}
      </p>
      {students.length === 0 ? (
        <Card>
          <CardDescription>{t("att.noStudents")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {students.map((s) => (
            <li key={s.enrollment_id} className="flex flex-col gap-2 rounded-xl border bg-card p-3">
              <p className="break-words font-semibold">
                {s.roll_no !== null ? <span className="me-2 text-sm font-normal tabular-nums text-muted-foreground">{s.roll_no}</span> : null}
                {s.name}
              </p>
              <StatusChips counts={s.totals} />
              {marked_dates.length > 0 ? (
                <details>
                  <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium underline">{t("rc.report.byDay")}</summary>
                  <ul className="grid grid-cols-5 gap-1 sm:grid-cols-7 lg:grid-cols-[repeat(auto-fill,minmax(3.5rem,1fr))]">
                    {marked_dates.map((d) => {
                      const status = s.days[d];
                      return (
                        <li
                          key={d}
                          aria-label={`${formatDate(d)}: ${status ? t(`rc.status.${status}`) : t("rc.notMarked")}`}
                          className={cn("flex flex-col items-center rounded-md border py-1 text-sm", status && STATUS_TONE[status])}
                        >
                          <span aria-hidden="true" className="text-xs tabular-nums">
                            {Number(d.slice(8))}
                          </span>
                          <span aria-hidden="true" className="font-semibold">
                            {status ? t(`rc.short.${status}`) : "–"}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
