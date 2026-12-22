"use client";

import { useState } from "react";
import { useSchoolStore } from "@/components/admin/school-store";
import { ChildSwitcher, useChild } from "@/components/parent/child-switcher";
import { ATTENDANCE_TONE } from "@/components/parent/attendance-badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { presentPercent } from "@/lib/attendance";
import { formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { fullName } from "@/lib/school";
import { cn } from "@/lib/utils";
import type { AttendanceStatus } from "@/mocks/school-types";

const STATUSES: AttendanceStatus[] = ["present", "late", "absent", "leave"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** Month calendar of the selected child's attendance, with counts and % present. */
export function ParentAttendance() {
  const t = getT();
  const { data } = useSchoolStore();
  const child = useChild();
  const months = [...new Set(data.attendance.map((r) => r.date.slice(0, 7)))].sort();
  const thisMonth = data.today.slice(0, 7);
  if (!months.includes(thisMonth)) months.push(thisMonth);
  const [month, setMonth] = useState(thisMonth);
  const at = months.indexOf(month);

  const records = child ? data.attendance.filter((r) => r.student_id === child.id && r.date.startsWith(month)) : [];
  const byDate = new Map(records.map((r) => [r.date, r.status]));
  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
  const percent = presentPercent(records);

  return (
    <div className="flex flex-col gap-4">
      <ChildSwitcher />
      {child ? (
        <>
          <h1 className="text-xl font-semibold">{t("parent.attendanceOf", { name: fullName(child) })}</h1>
          {/* max-w-md: square day cells would grow to ~130px on desktop and push the summary off screen. */}
          <Card className="flex w-full max-w-md flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <Button variant="outline" className="min-w-11" disabled={at <= 0} onClick={() => setMonth(months[at - 1])} aria-label={t("parent.prevMonth")}>
                <span aria-hidden="true" className="rtl:rotate-180">‹</span>
              </Button>
              <p className="font-semibold" aria-live="polite">
                {formatMonth(month)}
              </p>
              <Button variant="outline" className="min-w-11" disabled={at >= months.length - 1} onClick={() => setMonth(months[at + 1])} aria-label={t("parent.nextMonth")}>
                <span aria-hidden="true" className="rtl:rotate-180">›</span>
              </Button>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-xs">
              {WEEKDAYS.map((d) => (
                <div key={d} className="py-1 font-medium text-muted-foreground">
                  {t(`cal.${d}`)}
                </div>
              ))}
              {Array.from({ length: lead }, (_, i) => (
                <div key={`lead-${i}`} />
              ))}
              {Array.from({ length: daysInMonth }, (_, i) => {
                const date = `${month}-${String(i + 1).padStart(2, "0")}`;
                const status = byDate.get(date);
                return (
                  <div
                    key={date}
                    role="img"
                    aria-label={`${i + 1}: ${status ? t(`att.status.${status}`) : date > data.today ? t("parent.dayFuture") : t("parent.dayNone")}`}
                    className={cn(
                      "flex aspect-square flex-col items-center justify-center rounded-md",
                      status ? ATTENDANCE_TONE[status] : "text-muted-foreground",
                      date === data.today && "ring-2 ring-primary",
                    )}
                  >
                    <span aria-hidden="true" className="text-sm font-medium">
                      {i + 1}
                    </span>
                    {status ? (
                      <span aria-hidden="true" className="text-xs font-semibold leading-none">
                        {t(`att.short.${status}`)}
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {records.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("parent.noAttendance")}</p>
            ) : (
              <>
                <p className="text-sm font-semibold">{t("parent.percent", { percent: String(percent ?? 0) })}</p>
                <ul className="flex flex-wrap gap-2 text-sm">
                  {STATUSES.map((s) => (
                    <li key={s} className={cn("rounded-full px-2.5 py-1", ATTENDANCE_TONE[s])}>
                      {t(`att.short.${s}`)} = {t(`att.status.${s}`)}: {records.filter((r) => r.status === s).length}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </>
      ) : null}
    </div>
  );
}
