"use client";

import { useState } from "react";
import { z } from "zod";
import Link from "next/link";
import { useSchoolStore } from "@/components/admin/school-store";
import { BackLink } from "@/components/admin/student-detail";
import { PrototypeNote } from "@/components/platform/prototype-note";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { buildChallans } from "@/lib/fees";
import { formatDate, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { classIdOf, fullName, nextChallanNo } from "@/lib/school";
import type { FeeChallan, FeeChallanItem } from "@/mocks/school-types";

/** Pick class + month + due date, preview the new challans, then issue them. */
export function GenerateChallans() {
  const t = getT();
  const { data, addChallans, newId } = useSchoolStore();
  const [classId, setClassId] = useState("");
  const [period, setPeriod] = useState(data.today.slice(0, 7));
  const [dueDate, setDueDate] = useState(`${data.today.slice(0, 7)}-28`);
  const [preview, setPreview] = useState<{ challans: FeeChallan[]; items: FeeChallanItem[] }>();
  const [issued, setIssued] = useState<number>();
  const [errors, setErrors] = useState<{ classId?: string; period?: string; dueDate?: string }>({});

  const makePreview = () => {
    const schema = z.object({
      classId: z.string().min(1, t("gen.err.class")),
      period: z.string().regex(/^\d{4}-\d{2}$/, t("gen.err.month")),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, t("gen.err.dueDate")).refine((d) => d >= data.today, t("gen.err.dueDate")),
    });
    const result = schema.safeParse({ classId, period, dueDate });
    const fieldErrors = result.success ? {} : z.flattenError(result.error).fieldErrors;
    setErrors({ classId: fieldErrors.classId?.[0], period: fieldErrors.period?.[0], dueDate: fieldErrors.dueDate?.[0] });
    if (!result.success) return;
    let n = 0;
    setPreview(
      buildChallans(data, {
        students: data.students.filter((s) => s.status === "active" && classIdOf(data, s) === classId),
        classIdOf: (s) => classIdOf(data, s) ?? "",
        structures: data.fee_structures,
        heads: data.fee_heads,
        period,
        issue_date: data.today,
        due_date: dueDate,
        newId: () => newId("fee"),
        nextChallanNo: () => nextChallanNo(data, period, n++),
      }),
    );
  };

  if (issued !== undefined) {
    return (
      <div className="flex flex-col gap-4">
        <Card role="status">
          <CardTitle>{t("gen.done", { count: String(issued) })}</CardTitle>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <Link href="/admin/fees" className={buttonVariants()}>
              {t("gen.openList")}
            </Link>
            <Button
              variant="outline"
              onClick={() => {
                setIssued(undefined);
                setPreview(undefined);
              }}
            >
              {t("gen.another")}
            </Button>
          </div>
        </Card>
        <PrototypeNote />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <BackLink href="/admin/fees" label={t("fees.back")} />
      <h1 className="text-xl font-semibold">{t("fees.generate")}</h1>

      <Card className="flex flex-col gap-4">
        <div className="grid gap-4 md:grid-cols-3">
          <FormField id="gen-class" label={t("fees.class")} error={errors.classId}>
            <select
              {...fieldAria("gen-class", errors.classId)}
              value={classId}
              onChange={(e) => {
                setClassId(e.target.value);
                setPreview(undefined);
              }}
              className={fieldClass}
            >
              <option value="">{t("gen.chooseClass")}</option>
              {data.classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="gen-month" label={t("fees.month")} error={errors.period}>
            <input
              type="month"
              {...fieldAria("gen-month", errors.period)}
              value={period}
              onChange={(e) => {
                setPeriod(e.target.value);
                setPreview(undefined);
              }}
              className={fieldClass}
            />
          </FormField>
          <FormField id="gen-due" label={t("gen.dueDate")} error={errors.dueDate}>
            <input
              type="date"
              {...fieldAria("gen-due", errors.dueDate)}
              value={dueDate}
              min={data.today}
              onChange={(e) => {
                setDueDate(e.target.value);
                setPreview(undefined);
              }}
              className={fieldClass}
            />
          </FormField>
        </div>
        <Button className="self-start" onClick={makePreview}>
          {t("gen.preview")}
        </Button>
      </Card>

      {preview ? (
        <Card className="flex flex-col gap-3">
          <CardTitle>{t("gen.previewTitle", { month: formatMonth(period), due: formatDate(dueDate) })}</CardTitle>
          {preview.challans.length === 0 ? (
            <p className="text-sm">{t("gen.nothing")}</p>
          ) : (
            <>
              <ul className="divide-y text-sm">
                {preview.challans.map((c) => {
                  const lines = preview.items.filter((i) => i.challan_id === c.id);
                  const student = data.students.find((s) => s.id === lines[0]?.student_id);
                  const own = lines.filter((l) => !l.carried_from_challan_id).reduce((a, l) => a + l.amount_minor, 0);
                  const arrears = lines.filter((l) => l.carried_from_challan_id).reduce((a, l) => a + l.amount_minor, 0);
                  return (
                    <li key={c.id} className="flex justify-between gap-3 py-2">
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{student ? fullName(student) : ""}</span>
                        <span className="block text-xs text-muted-foreground">
                          {c.challan_no}
                          {arrears > 0 ? ` · ${t("gen.withArrears", { amount: formatRupees(arrears) })}` : ""}
                        </span>
                      </span>
                      <span className="shrink-0 tabular-nums">{formatRupees(own)}</span>
                    </li>
                  );
                })}
              </ul>
              <Button
                onClick={() => {
                  addChallans(preview);
                  setIssued(preview.challans.length);
                }}
              >
                {t("gen.issue", { count: String(preview.challans.length) })}
              </Button>
            </>
          )}
        </Card>
      ) : null}
      <PrototypeNote />
    </div>
  );
}
