import { Suspense } from "react";
import { AttendanceProblem } from "@/components/roll-call/bits";
import { LeaveCount } from "@/components/roll-call/leave-count";
import { SectionCard } from "@/components/roll-call/section-card";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { leaveEnabled } from "@/lib/leave/flags";
import { scall, signal } from "@/lib/school/api";
import { getCurrentTenant } from "@/lib/tenant";

/** API mode: the signed-in teacher's sections today. The API decides which sections those are. */
export async function ApiTeacherDay() {
  const t = getT();
  const me = await requireUser("/teacher");
  const day = await scall((c) => c.GET("/api/v1/attendance/sections", { cache: "no-store", signal: signal() }));
  if (day.kind !== "ok") return <AttendanceProblem result={day} />;
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t("teacher.hello", { name: me.username })}</h1>
        <p className="text-sm text-muted-foreground">{t("teacher.today", { date: formatDate(day.data.today) })}</p>
      </div>
      {leaveEnabled(await getCurrentTenant()) ? (
        <Suspense fallback={null}>
          <LeaveCount href="/teacher/attendance/leave" />
        </Suspense>
      ) : null}
      {day.data.sections.length === 0 ? (
        <Card>
          <CardTitle>{t("teacher.noClassTitle")}</CardTitle>
          <CardDescription>{t("teacher.noClassBody")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {day.data.sections.map((s) => (
            <li key={s.section_id}>
              <SectionCard section={s} href={`/teacher/attendance?section=${s.section_id}`} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
