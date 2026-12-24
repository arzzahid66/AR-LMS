"use client";

import { useState } from "react";
import { PdfButton } from "@/components/fee-desk/pdf-button";
import { fieldClass } from "@/components/ui/field";
import { getT } from "@/lib/i18n";

export type PrintClass = { id: string; name: string; sections: { id: string; name: string }[] };

/** Print all challans of a class or section for a month, as one PDF. */
export function ClassPrint({ classes, classId, sectionId, period }: { classes: PrintClass[]; classId?: string; sectionId?: string; period: string }) {
  const t = getT();
  const [picked, setClass] = useState(classId ?? "");
  const [section, setSection] = useState(sectionId ?? "");
  const [month, setMonth] = useState(period);
  const chosen = classes.find((c) => c.id === picked);
  const section_id = chosen?.sections.find((s) => s.id === section)?.id;
  const ready = chosen && /^\d{4}-\d{2}$/.test(month);
  return (
    <details className="rounded-xl border bg-card px-3 print:hidden">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium underline">{t("pdf.class")}</summary>
      <div className="flex flex-col gap-3 pb-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
            {t("pdf.classLabel")}
            <select
              value={picked}
              onChange={(e) => {
                setClass(e.target.value);
                setSection("");
              }}
              className={fieldClass}
            >
              <option value="">{t("rep.list.chooseClass")}</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          {chosen && chosen.sections.length > 0 ? (
            <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
              {t("pdf.sectionLabel")}
              <select value={section_id ?? ""} onChange={(e) => setSection(e.target.value)} className={fieldClass}>
                <option value="">{t("acd.students.allSections")}</option>
                {chosen.sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
            {t("pdf.monthLabel")}
            <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={fieldClass} />
          </label>
        </div>
        {ready ? (
          // A new choice starts clean: no old file or message stays under it.
          <PdfButton key={`${picked} ${section_id} ${month}`} target={{ kind: "class", class_id: picked, period: month, section_id }} label={t("pdf.classButton")} variant="default" />
        ) : (
          <p className="text-sm text-muted-foreground">{t("pdf.classChoose")}</p>
        )}
      </div>
    </details>
  );
}
