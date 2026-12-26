import Link from "next/link";
import { Suspense } from "react";
import { AlertsPanel } from "@/components/roll-call/alerts-panel";
import { AttendanceProblem } from "@/components/roll-call/bits";
import { LeaveCount } from "@/components/roll-call/leave-count";
import { SectionCard, sectionName } from "@/components/roll-call/section-card";
import { AttendanceTabs } from "@/components/staff-attendance/tabs";
import { NoAccess, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { leaveEnabled } from "@/lib/leave/flags";
import { alertsEnabled } from "@/lib/parent/alerts";
import { pageParam } from "@/lib/parent/views";
import { isoDate } from "@/lib/roll-call/sheet";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";

/** API mode: the office day view. Every section the caller may see, for one date. */
export async function ApiDayView({ date, alertsPage }: { date?: string; alertsPage?: string }) {
  const t = getT();
  const me = await settingsUser("/admin/attendance");
  if (!can(me.permissions, "attendance.view")) return <NoAccess />;
  const [day, branches] = await Promise.all([
    scall((c) => c.GET("/api/v1/attendance/sections", { params: { query: { date: isoDate(date) } }, cache: "no-store", signal: signal() })),
    can(me.permissions, "branches.view") ? scall((c) => c.GET("/api/v1/branches", { cache: "no-store", signal: signal() })) : null,
  ]);
  const school = await getCurrentTenant();
  const staffTab = can(me.permissions, "staff.view") && enabledModules(school).includes("attendance");
  const header = (
    <>
      <PageHeader title={t("rc.title")} description={t("rc.desc")} />
      {staffTab ? <AttendanceTabs active="students" /> : null}
    </>
  );
  if (day.kind !== "ok") {
    return (
      <>
        {header}
        <AttendanceProblem result={day} back={date ? { href: "/admin/attendance", label: t("rc.backToday") } : undefined} />
      </>
    );
  }
  const { sections, today } = day.data;
  // Class names repeat across branches: name the branch when more than one is on screen.
  const branchNames = new Map(branches?.kind === "ok" && new Set(sections.map((s) => s.branch_id)).size > 1 ? branches.data.map((b) => [b.id, b.name]) : []);
  const marked = sections.filter((s) => s.marked).length;

  return (
    <div className="flex flex-col gap-4">
      {header}
      {/* key: the input shows the date of this view after navigating */}
      <form key={day.data.date} className="flex items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium md:max-w-56">
          {t("rc.date")}
          <input type="date" name="date" defaultValue={day.data.date} max={today} required className={fieldClass} />
        </label>
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          {t("rc.show")}
        </button>
      </form>
      <p className="text-sm text-muted-foreground">
        {formatDate(day.data.date)} · {t("rc.sectionsMarked", { marked: String(marked), total: String(sections.length) })}
      </p>
      {leaveEnabled(school) ? (
        <Suspense fallback={null}>
          <LeaveCount href="/admin/attendance/leave" />
        </Suspense>
      ) : null}
      {sections.length === 0 ? (
        <Card>
          <CardDescription>{t("rc.noSections")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3 lg:grid lg:grid-cols-2">
          {sections.map((s) => (
            <li key={s.section_id} className="flex flex-col gap-1">
              <SectionCard section={s} href={`/admin/attendance/${s.section_id}?date=${day.data.date}`} note={branchNames.get(s.branch_id)} />
              <Link
                href={`/admin/attendance/${s.section_id}/report?month=${day.data.date.slice(0, 7)}`}
                className="inline-flex min-h-11 items-center self-start text-sm font-medium underline"
              >
                {t("rc.report.open")}
                <span className="sr-only">: {sectionName(s)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {alertsEnabled(school) ? (
        // The class list never waits for the alert numbers (slow mobile data).
        <Suspense fallback={null}>
          <AlertsPanel
            date={day.data.date}
            page={pageParam(alertsPage)}
            canEdit={can(me.permissions, "settings.manage")}
            canOpenStudent={can(me.permissions, "students.view")}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
