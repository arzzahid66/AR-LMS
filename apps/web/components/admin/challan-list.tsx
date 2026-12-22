"use client";

import { useState } from "react";
import Link from "next/link";
import { FeeStatusBadge } from "@/components/admin/badges";
import { useSchoolStore } from "@/components/admin/school-store";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { challanPaid, challanStatus, challanStudentId, challanTotal, type FeeStatus } from "@/lib/fees";
import { formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { classIdOf, fullName, sectionLabel } from "@/lib/school";

const STATUSES: FeeStatus[] = ["issued", "partial", "paid", "overdue"];

export function ChallanList() {
  const t = getT();
  const { data } = useSchoolStore();
  const periods = [...new Set(data.challans.map((c) => c.period))].sort().reverse();
  const [period, setPeriod] = useState(periods[0] ?? "");
  const [classId, setClassId] = useState("");
  const [status, setStatus] = useState<FeeStatus | "">("");

  const rows = data.challans
    .filter((c) => c.period === period)
    .map((c) => {
      const student = data.students.find((s) => s.id === challanStudentId(data, c.id));
      const total = challanTotal(data, c.id);
      const paid = challanPaid(data, c.id);
      return { challan: c, student, total, paid, balance: total - paid, status: challanStatus(data, c, data.today) };
    })
    .filter((r) => (!classId || (r.student && classIdOf(data, r.student) === classId)) && (!status || r.status === status));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{t("nav.fees")}</h1>
        <div className="flex w-full gap-2 sm:w-auto">
          <Link href="/admin/fees/collect" className={buttonVariants({ className: "flex-1 sm:flex-none" })}>
            {t("fees.collect")}
          </Link>
          <Link href="/admin/fees/generate" className={buttonVariants({ variant: "outline", className: "flex-1 sm:flex-none" })}>
            {t("fees.generate")}
          </Link>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fees.month")}
          <select value={period} onChange={(e) => setPeriod(e.target.value)} className={fieldClass}>
            {periods.map((p) => (
              <option key={p} value={p}>
                {formatMonth(p)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fees.class")}
          <select value={classId} onChange={(e) => setClassId(e.target.value)} className={fieldClass}>
            <option value="">{t("common.all")}</option>
            {data.classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fees.status")}
          <select value={status} onChange={(e) => setStatus(e.target.value as FeeStatus | "")} className={fieldClass}>
            <option value="">{t("common.all")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`feeStatus.${s}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {t("fees.count", { count: String(rows.length) })}
      </p>

      {rows.length === 0 ? (
        <Card className="flex flex-col items-start gap-3">
          <p className="text-sm">{t("fees.empty")}</p>
          <Button
            variant="outline"
            onClick={() => {
              setClassId("");
              setStatus("");
            }}
          >
            {t("common.clearFilters")}
          </Button>
        </Card>
      ) : (
        <>
          <ul className="flex flex-col gap-2 lg:hidden">
            {rows.map((r) => (
              <li key={r.challan.id}>
                <Link href={`/admin/fees/challans/${r.challan.id}`} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Card className="flex flex-col gap-1 p-3 hover:bg-muted">
                    <div className="flex items-center gap-2">
                      <p className="min-w-0 flex-1 truncate font-semibold">{r.student ? fullName(r.student) : ""}</p>
                      <FeeStatusBadge status={r.status} />
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {r.challan.challan_no} · {r.student ? `${r.student.admission_no} · ${sectionLabel(data, r.student.section_id)}` : ""}
                    </p>
                    <p className="text-sm tabular-nums">
                      {t("fees.totalPaidBalance", { total: formatRupees(r.total), paid: formatRupees(r.paid), balance: formatRupees(r.balance) })}
                    </p>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>

          <div className="hidden overflow-x-auto rounded-xl border lg:block">
            <table className="w-full text-sm">
              <thead className="bg-muted">
                <tr>
                  {(["challan", "student", "class", "total", "paid", "balance", "status"] as const).map((col) => (
                    <th key={col} scope="col" className="px-3 py-2 text-start font-medium">
                      {t(`fees.col.${col}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.challan.id} className="border-t hover:bg-muted">
                    <td className="px-3 py-1">
                      <Link href={`/admin/fees/challans/${r.challan.id}`} className="flex min-h-11 items-center whitespace-nowrap font-medium hover:underline">
                        {r.challan.challan_no}
                      </Link>
                    </td>
                    <td className="px-3 py-1">{r.student ? `${fullName(r.student)} (${r.student.admission_no})` : ""}</td>
                    <td className="px-3 py-1">{r.student ? sectionLabel(data, r.student.section_id) : ""}</td>
                    <td className="whitespace-nowrap px-3 py-1 tabular-nums">{formatRupees(r.total)}</td>
                    <td className="whitespace-nowrap px-3 py-1 tabular-nums">{formatRupees(r.paid)}</td>
                    <td className="whitespace-nowrap px-3 py-1 tabular-nums">{formatRupees(r.balance)}</td>
                    <td className="px-3 py-1">
                      <FeeStatusBadge status={r.status} />
                    </td>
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
