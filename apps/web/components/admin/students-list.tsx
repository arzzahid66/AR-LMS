"use client";

import { useState } from "react";
import Link from "next/link";
import { StudentStatusBadge } from "@/components/admin/badges";
import { useSchoolStore } from "@/components/admin/school-store";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { getT } from "@/lib/i18n";
import { fullName, guardiansOf, matchesStudent, sectionLabel } from "@/lib/school";
import type { StudentStatus } from "@/mocks/school-types";

const STATUSES: StudentStatus[] = ["active", "inactive", "alumni"];

export function StudentsList() {
  const t = getT();
  const { data } = useSchoolStore();
  const [query, setQuery] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [status, setStatus] = useState<StudentStatus | "">("active");

  const shown = data.students
    .filter((s) => (!sectionId || s.section_id === sectionId) && (!status || s.status === status) && matchesStudent(data, s, query))
    .sort((a, b) => fullName(a).localeCompare(fullName(b)));
  const clear = () => {
    setQuery("");
    setSectionId("");
    setStatus("");
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{t("nav.students")}</h1>
        <Link href="/admin/students/new" className={buttonVariants()}>
          {t("students.register")}
        </Link>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("students.search")}
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("students.searchPlaceholder")} className={fieldClass} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("students.classSection")}
          <select value={sectionId} onChange={(e) => setSectionId(e.target.value)} className={fieldClass}>
            <option value="">{t("common.all")}</option>
            {data.sections.map((s) => (
              <option key={s.id} value={s.id}>
                {sectionLabel(data, s.id)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("students.status")}
          <select value={status} onChange={(e) => setStatus(e.target.value as StudentStatus | "")} className={fieldClass}>
            <option value="">{t("common.all")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`studentStatus.${s}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {t("students.count", { count: String(shown.length), total: String(data.students.length) })}
      </p>

      {shown.length === 0 ? (
        <Card className="flex flex-col items-start gap-3">
          <p className="text-sm">{t("students.empty")}</p>
          <Button variant="outline" onClick={clear}>
            {t("common.clearFilters")}
          </Button>
        </Card>
      ) : (
        <>
          <ul className="flex flex-col gap-2 md:hidden">
            {shown.map((s) => (
              <li key={s.id}>
                <Link href={`/admin/students/${s.id}`} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Card className="flex items-center gap-3 p-3 hover:bg-muted">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{fullName(s)}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {s.admission_no} · {sectionLabel(data, s.section_id)} · {guardiansOf(data, s.family_id)[0]?.phone}
                      </p>
                    </div>
                    <StudentStatusBadge status={s.status} />
                  </Card>
                </Link>
              </li>
            ))}
          </ul>

          <div className="hidden overflow-x-auto rounded-xl border md:block">
            <table className="w-full text-sm">
              <thead className="bg-muted">
                <tr>
                  {(["name", "admissionNo", "classSection", "guardian", "status"] as const).map((col) => (
                    <th key={col} scope="col" className="px-3 py-2 text-start font-medium">
                      {t(`students.col.${col}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => {
                  const g = guardiansOf(data, s.family_id)[0];
                  return (
                    <tr key={s.id} className="border-t hover:bg-muted">
                      <td className="px-3 py-1">
                        <Link href={`/admin/students/${s.id}`} className="flex min-h-11 items-center font-medium hover:underline">
                          {fullName(s)}
                        </Link>
                      </td>
                      <td className="px-3 py-1 tabular-nums">{s.admission_no}</td>
                      <td className="px-3 py-1">{sectionLabel(data, s.section_id)}</td>
                      <td className="px-3 py-1">{g ? `${fullName(g)} · ${g.phone}` : ""}</td>
                      <td className="px-3 py-1">
                        <StudentStatusBadge status={s.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
