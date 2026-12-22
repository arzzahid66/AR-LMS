"use client";

import Link from "next/link";
import { useSchoolStore } from "@/components/admin/school-store";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { defaulters, monthSummary } from "@/lib/fees";
import { formatCount } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { fullName, sectionLabel } from "@/lib/school";

/** Admin / accountant home. Each block shows only when its module is on; the accountant sees the fee parts. */
export function AdminDashboard() {
  const t = getT();
  const { data, role, modules } = useSchoolStore();
  const isAdmin = role === "admin";
  const showStudents = isAdmin && modules.includes("students");
  const showAttendance = isAdmin && modules.includes("attendance");
  const showFees = modules.includes("fees");
  const period = data.today.slice(0, 7);
  const fees = showFees ? monthSummary(data, period) : null;
  const late = showFees ? defaulters(data, data.today).slice(0, 5) : [];
  const activeStudents = data.students.filter((s) => s.status === "active").length;
  const { present, total } = data.attendance_today;

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold">{t("nav.dashboard")}</h1>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {showStudents ? <Kpi label={t("dash.students")} value={formatCount(activeStudents)} /> : null}
        {showAttendance ? (
          <Kpi label={t("dash.attendanceToday")} value={`${Math.round((present / total) * 100)}%`} hint={t("dash.presentOf", { present: String(present), total: String(total) })} />
        ) : null}
        {fees ? (
          <>
            <Kpi label={t("dash.billed")} value={formatRupees(fees.billed)} />
            <Kpi label={t("dash.collected")} value={formatRupees(fees.collected)} />
            <Kpi label={t("dash.outstanding")} value={formatRupees(fees.outstanding)} />
          </>
        ) : null}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {showFees ? (
          <Card>
            <CardTitle>{t("dash.defaulters")}</CardTitle>
            {late.length === 0 ? (
              <CardDescription>{t("dash.noDefaulters")}</CardDescription>
            ) : (
              <ul className="mt-2 divide-y">
                {late.map((d) => {
                  const student = data.students.find((s) => s.id === d.student_id)!;
                  const row = (
                    <>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{fullName(student)}</span>
                          <span className="block text-xs text-muted-foreground">
                            {student.admission_no} · {sectionLabel(data, student.section_id)}
                          </span>
                        </span>
                        <span className="shrink-0 font-semibold tabular-nums">{formatRupees(d.overdue_minor)}</span>
                    </>
                  );
                  return (
                    <li key={d.student_id}>
                      {modules.includes("students") ? (
                        <Link href={`/admin/students/${student.id}`} className="flex min-h-11 items-center gap-3 py-2 hover:bg-muted">
                          {row}
                        </Link>
                      ) : (
                        <div className="flex min-h-11 items-center gap-3 py-2">{row}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        ) : null}

        <Card>
          <CardTitle>{t("dash.quickLinks")}</CardTitle>
          <div className="mt-3 flex flex-col gap-2">
            {modules.includes("students") ? (
              <Link href="/admin/students/new" className={buttonVariants({ variant: "outline" })}>
                {t("students.register")}
              </Link>
            ) : null}
            {showFees ? (
              <>
                <Link href="/admin/fees/collect" className={buttonVariants({ variant: "outline" })}>
                  {t("fees.collect")}
                </Link>
                <Link href="/admin/fees/generate" className={buttonVariants({ variant: "outline" })}>
                  {t("fees.generate")}
                </Link>
              </>
            ) : null}
          </div>
        </Card>
      </div>
    </div>
  );
}

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-3 md:p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums md:text-xl">{value}</p>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </Card>
  );
}
