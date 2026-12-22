"use client";

import Link from "next/link";
import { notFound } from "next/navigation";
import { FeeStatusBadge, StudentStatusBadge } from "@/components/admin/badges";
import { useSchoolStore } from "@/components/admin/school-store";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { challanBalance, challanStatus, challanStudentId, challanTotal } from "@/lib/fees";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { fullName, guardiansOf, sectionLabel } from "@/lib/school";

export function StudentDetail({ id }: { id: string }) {
  const t = getT();
  const { data, modules } = useSchoolStore();
  const student = data.students.find((s) => s.id === id);
  if (!student) notFound();

  const family = data.families.find((f) => f.id === student.family_id);
  const guardians = guardiansOf(data, student.family_id);
  const siblings = data.students.filter((s) => s.family_id === student.family_id && s.id !== student.id);
  const challans = data.challans
    .filter((c) => challanStudentId(data, c.id) === student.id)
    .sort((a, b) => b.period.localeCompare(a.period));
  const owed = challans.reduce((acc, c) => acc + Math.max(challanBalance(data, c.id), 0), 0);

  return (
    <div className="flex flex-col gap-4">
      <BackLink href="/admin/students" label={t("students.back")} />
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold">{fullName(student)}</h1>
        <StudentStatusBadge status={student.status} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardTitle>{t("student.profile")}</CardTitle>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
            <Field label={t("students.col.admissionNo")} value={student.admission_no} />
            <Field label={t("students.col.classSection")} value={sectionLabel(data, student.section_id)} />
            <Field label={t("student.dob")} value={formatDate(student.dob)} />
            <Field label={t("student.gender")} value={t(`gender.${student.gender}`)} />
            <Field label={t("student.admittedOn")} value={formatDate(student.admitted_on)} />
            <Field label={t("student.formB")} value={student.form_b_no ?? t("common.none")} />
          </dl>
        </Card>

        <Card>
          <CardTitle>{t("student.family", { no: family?.family_no ?? "" })}</CardTitle>
          {guardians.map((g) => (
            <div key={g.id} className="mt-3 text-sm">
              <p className="font-medium">
                {fullName(g)} <span className="font-normal text-muted-foreground">({t(`relation.${g.relation}`)})</span>
              </p>
              <a href={`tel:${g.phone.replace(/\D/g, "")}`} className="inline-flex min-h-11 items-center underline">
                {g.phone}
              </a>
            </div>
          ))}
          {family ? <p className="text-sm text-muted-foreground">{family.address}</p> : null}
          <p className="mt-3 text-sm font-medium">{t("student.siblings")}</p>
          {siblings.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("student.noSiblings")}</p>
          ) : (
            <ul>
              {siblings.map((s) => (
                <li key={s.id}>
                  <Link href={`/admin/students/${s.id}`} className="flex min-h-11 items-center text-sm underline">
                    {fullName(s)} · {sectionLabel(data, s.section_id)}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {modules.includes("fees") ? (
        <Card>
          <CardTitle>{t("student.fees")}</CardTitle>
          <CardDescription>{t("student.owed", { amount: formatRupees(owed) })}</CardDescription>
          {challans.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">{t("student.noChallans")}</p>
          ) : (
            <ul className="mt-2 divide-y">
              {challans.map((c) => (
                <li key={c.id}>
                  <Link href={`/admin/fees/challans/${c.id}`} className="flex min-h-11 items-center gap-3 py-2 text-sm hover:bg-muted">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{c.challan_no}</span>
                      <span className="block text-xs text-muted-foreground">
                        {c.period} · {formatRupees(challanTotal(data, c.id))}
                      </span>
                    </span>
                    <FeeStatusBadge status={challanStatus(data, c, data.today)} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}

      <p className="text-sm text-muted-foreground">{t("common.historySoon")}</p>
    </div>
  );
}

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="inline-flex min-h-11 min-w-11 items-center self-start pe-2 text-sm font-medium hover:underline">
      <span aria-hidden="true" className="rtl:rotate-180">
        ←
      </span>
      &nbsp;{label}
    </Link>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}
