"use client";

import Link from "next/link";
import { useSchoolStore } from "@/components/admin/school-store";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { recordFor } from "@/lib/attendance";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { sectionLabel } from "@/lib/school";

/** Today's classes for the signed-in teacher, marked or not. */
export function TeacherHome() {
  const t = getT();
  const { data, modules } = useSchoolStore();
  const sections = data.session.teacher_section_ids;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t("teacher.hello", { name: data.session.teacher_name })}</h1>
        <p className="text-sm text-muted-foreground">{t("teacher.today", { date: formatDate(data.today) })}</p>
      </div>

      {sections.length === 0 ? (
        <Card>
          <CardTitle>{t("teacher.noClassTitle")}</CardTitle>
          <CardDescription>{t("teacher.noClassBody")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {sections.map((sectionId) => {
            const students = data.students.filter((s) => s.section_id === sectionId && s.status === "active");
            const marked = students.filter((s) => recordFor(data, s.id, data.today)).length;
            const done = students.length > 0 && marked === students.length;
            const body = (
              <Card className="flex items-center gap-3 p-3 hover:bg-muted">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{sectionLabel(data, sectionId)}</p>
                  <p className="text-sm text-muted-foreground">{t("teacher.studentsCount", { count: String(students.length) })}</p>
                </div>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 text-xs font-medium",
                    done ? "bg-success text-success-foreground" : "bg-warning text-warning-foreground",
                  )}
                >
                  {done ? t("teacher.marked") : t("teacher.notMarked")}
                </span>
              </Card>
            );
            return (
              <li key={sectionId}>
                {modules.includes("attendance") ? (
                  <Link
                    href={`/teacher/attendance?section=${sectionId}`}
                    className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {body}
                  </Link>
                ) : (
                  body
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
