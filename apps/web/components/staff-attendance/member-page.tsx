import { notFound } from "next/navigation";
import { AttendanceProblem, STATUS_TONE, StatusChips } from "@/components/roll-call/bits";
import { NoAccess, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { formatDate, formatDateTime, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { isoMonth } from "@/lib/roll-call/sheet";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { staffAccess } from "@/lib/staff-attendance/access";
import { duration } from "@/lib/staff-attendance/format";
import { hhmm } from "@/lib/staff-attendance/sheet";
import { cn } from "@/lib/utils";

/** API mode: one person's month, day by day. */
export async function StaffMemberPage({ staffId, month, branchId, only }: { staffId: string; month?: string; branchId?: string; only?: boolean }) {
  const t = getT();
  const { allowed } = await staffAccess("/admin/attendance/staff");
  if (!allowed) return <NoAccess />;
  if (!UUID_RE.test(staffId)) notFound();
  const r = await scall((c) =>
    c.GET("/api/v1/attendance/staff/members/{staff_id}", {
      params: { path: { staff_id: staffId }, query: { month: isoMonth(month) } },
      cache: "no-store",
      signal: signal(),
    }),
  );
  // The branch the report was on, so "back" returns to it.
  const from = branchId && UUID_RE.test(branchId) ? branchId : undefined;
  const query = new URLSearchParams({ ...(from ? { branch_id: from } : {}), ...(isoMonth(month) ? { month: month! } : {}), ...(only ? { only_absent_late: "true" } : {}) });
  const back = { href: `/admin/attendance/staff/report?${query}`, label: t("sta.backReport") };
  if (r.kind !== "ok") return <AttendanceProblem result={r} back={back} />;
  const m = r.data;
  // Newest first; days nobody marked are listed as such, never as absent.
  const days = [...m.days.map((d) => ({ date: d.date, record: d })), ...m.unmarked_dates.map((date) => ({ date, record: null }))].sort((a, b) =>
    b.date.localeCompare(a.date),
  );

  return (
    <div className="flex max-w-3xl flex-col gap-3">
      <PageHeader
        title={m.name}
        description={[m.employee_no, m.designation, m.active ? null : t("acd.status.inactive")].filter(Boolean).join(" · ")}
        back={back}
      />
      <form key={m.month} className="flex items-end gap-2">
        {from ? <input type="hidden" name="branch_id" value={from} /> : null}
        {only ? <input type="hidden" name="only_absent_late" value="true" /> : null}
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium md:max-w-56">
          {t("rc.report.month")}
          <input type="month" name="month" defaultValue={m.month} max={m.today.slice(0, 7)} required className={fieldClass} />
        </label>
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          {t("rc.show")}
        </button>
      </form>
      <h2 className="font-semibold">{t("rc.report.title", { month: formatMonth(m.month) })}</h2>
      <StatusChips counts={m.totals} />
      <p className="text-sm">{t("sta.totals", { unmarked: String(m.totals.unmarked), late: duration(t, m.totals.late_minutes) })}</p>
      {days.length === 0 ? (
        <Card>
          <CardDescription>{t("rc.report.none")}</CardDescription>
        </Card>
      ) : (
        <ul className="divide-y rounded-xl border">
          {days.map(({ date, record }) => (
            <li key={date} data-testid="staff-day" className="flex flex-col gap-1 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{formatDate(date)}</span>
                <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-medium", record ? STATUS_TONE[record.status] : "text-muted-foreground")}>
                  {record ? t(`rc.status.${record.status}`) : t("rc.notMarked")}
                </span>
              </div>
              {record ? (
                <>
                  <p className="break-words text-sm">
                    {[
                      record.check_in || record.check_out ? t("sta.times", { in: hhmm(record.check_in) || "?", out: hhmm(record.check_out) || "?" }) : null,
                      record.late_minutes ? t("sta.lateBy", { time: duration(t, record.late_minutes) }) : null,
                      record.worked_minutes !== null ? t("sta.worked", { time: duration(t, record.worked_minutes) }) : null,
                      record.shift_start || record.shift_end ? t("sta.shift", { start: hhmm(record.shift_start) || "?", end: hhmm(record.shift_end) || "?" }) : null,
                      record.note,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  <p className="break-words text-xs text-muted-foreground">
                    {t("sta.markedByAt", { name: record.marked_by_name, at: formatDateTime(record.marked_at) })}
                    {record.self_marked ? ` · ${t("sta.self")}` : ""}
                  </p>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
