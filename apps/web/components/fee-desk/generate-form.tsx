"use client";

import Link from "next/link";
import { useState, useTransition, type FormEvent } from "react";
import { unstable_rethrow } from "next/navigation";
import type { components } from "@fss/api-client";
import { FormAlert } from "@/components/auth/form-bits";
import { PdfButton } from "@/components/fee-desk/pdf-button";
import { Line, rupees } from "@/components/fee-desk/line";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { generateChallans, previewChallans, type GenerateInput } from "@/lib/fee-desk/actions";
import { formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";

type Named = { id: string; name: string };
export type ClassChoice = Named & { sections: Named[]; extras: Named[] };

type Planned = components["schemas"]["PlannedStudent"];

function PlannedRow({ s }: { s: Planned }) {
  const t = getT();
  return (
    <li className="flex flex-col gap-1 py-2">
      <div className="flex justify-between gap-2">
        <span className="min-w-0 break-words">
          {s.name} · {s.admission_no}
        </span>
        <span className="shrink-0 text-end tabular-nums">
          {s.state === "new" ? (
            <>
              <span className="block text-muted-foreground">{t("fd.gen.willCreate")}</span>
              <span className="block font-semibold">{rupees(s.total_minor ?? 0)}</span>
            </>
          ) : (
            <span className="text-muted-foreground">{t(s.state === "held" ? "fd.gen.held" : "fd.gen.has")}</span>
          )}
        </span>
      </div>
      {s.discounts?.map((d) => (
        <p key={d.adjustment_id} className="text-xs">
          {t("fd.gen.discountLine", { head: d.description, amount: rupees(d.amount_minor) })}
        </p>
      ))}
      {s.state === "new" && s.total_minor === 0 ? <p className="text-xs font-medium">{t("fd.challan.nothing")}</p> : null}
    </li>
  );
}

type Step =
  | { kind: "edit" }
  | { kind: "preview"; input: GenerateInput; preview: components["schemas"]["Preview"] }
  | { kind: "done"; section_id: string | null; period: string; created: number; skipped: number; held: number; total_minor: number };

/** Choose, preview, confirm. Changing anything means a new preview. */
export function GenerateForm({ classes, today }: { classes: ClassChoice[]; today: string }) {
  const t = getT();
  const [classId, setClassId] = useState(classes[0]!.id);
  const [sectionId, setSectionId] = useState("");
  const [period, setPeriod] = useState(today.slice(0, 7));
  const [due, setDue] = useState("");
  const [extras, setExtras] = useState<string[]>([]);
  const [step, setStep] = useState<Step>({ kind: "edit" });
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const chosen = classes.find((c) => c.id === classId) ?? classes[0]!;

  const run = (work: () => Promise<void>, lost: "sch.err.unavailable" | "fd.err.noAnswer" = "sch.err.unavailable") => {
    setError("");
    start(async () => {
      try {
        await work();
      } catch (e) {
        unstable_rethrow(e);
        setError(t(lost));
      }
    });
  };

  const preview = (event: FormEvent) => {
    event.preventDefault();
    if (!period || !due) return setError(t("fd.gen.fill"));
    const input: GenerateInput = { class_id: chosen.id, section_id: sectionId || null, period, due_date: due, extra_head_ids: extras };
    run(async () => {
      const r = await previewChallans(input);
      if (r.ok) setStep({ kind: "preview", input, preview: r.preview });
      else setError(r.error);
    });
  };

  const confirm = (input: GenerateInput) =>
    run(async () => {
      const r = await generateChallans(input);
      if (r.ok) setStep({ kind: "done", section_id: input.section_id, period: input.period, created: r.created, skipped: r.skipped, held: r.held, total_minor: r.total_minor });
      else setError(r.error);
    }, "fd.err.noAnswer");

  if (step.kind === "done") {
    return (
      <Card className="flex flex-col gap-3">
        <p role="status" className="font-semibold">
          {t("fd.gen.done", { created: String(step.created), total: rupees(step.total_minor) })}
        </p>
        {step.skipped > 0 ? <CardDescription>{t("fd.gen.skipped", { count: String(step.skipped) })}</CardDescription> : null}
        {step.held > 0 ? (
          <>
            <p role="alert" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
              {t("fd.gen.heldDone", { count: String(step.held) })}
            </p>
            <Link href="/admin/fees/discounts?tab=active" className={buttonVariants({ variant: "outline" })}>
              {t("fd.gen.openDiscounts")}
            </Link>
          </>
        ) : null}
        <Link href={`/admin/fees?period=${step.period}&class_id=${chosen.id}`} className={buttonVariants()}>
          {t("fd.gen.open")}
        </Link>
        <PdfButton target={{ kind: "class", class_id: chosen.id, period: step.period, section_id: step.section_id ?? undefined }} label={t("pdf.class")} />
        <Button type="button" variant="outline" onClick={() => setStep({ kind: "edit" })}>
          {t("fd.gen.another")}
        </Button>
      </Card>
    );
  }

  if (step.kind === "preview") {
    const p = step.preview;
    const section = chosen.sections.find((s) => s.id === step.input.section_id);
    const held = p.students.filter((s) => s.state === "held");
    const adjusted = held.length > 0 || p.students.some((s) => s.discounts?.length);
    return (
      <Card className="flex flex-col gap-3">
        <CardTitle>{t("fd.gen.previewTitle")}</CardTitle>
        <CardDescription>
          {chosen.name}
          {section ? ` - ${section.name}` : ""} · {formatMonth(p.period)}
        </CardDescription>
        <dl className="flex flex-col gap-1">
          {p.items.map((i) => (
            <Line key={i.fee_head_id} label={i.description} value={formatRupees(i.amount_minor)} />
          ))}
          <Line label={t(adjusted ? "fd.gen.eachBefore" : "fd.gen.each")} value={formatRupees(p.challan_total_minor)} strong />
          <Line label={t("fd.gen.new")} value={String(p.new_count)} />
          <Line label={t("fd.gen.existing")} value={String(p.existing_count)} />
          {held.length > 0 ? <Line label={t("fd.gen.heldCount")} value={String(held.length)} /> : null}
          <Line label={t("fees.total")} value={formatRupees(p.total_minor)} strong />
        </dl>
        {held.length > 0 ? (
          <div role="alert" className="flex flex-col gap-2 rounded-md bg-warning p-3 text-sm text-warning-foreground">
            <p className="font-semibold">{t("fd.gen.heldTitle")}</p>
            <p>{t("fd.gen.heldWhy")}</p>
            <ul className="flex flex-col gap-1">
              {held.map((s) => (
                <li key={s.student_id}>
                  <Link href={`/admin/fees/discounts?student=${s.student_id}`} className="inline-flex min-h-11 items-center break-words font-medium underline">
                    {t("fd.gen.heldStudent", { name: s.name, heads: (s.held_heads ?? []).join(", ") })}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <details open={adjusted}>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium underline">{t("fd.gen.students")}</summary>
          <ul className="divide-y text-sm">
            {p.students.map((s) => (
              <PlannedRow key={s.student_id} s={s} />
            ))}
          </ul>
        </details>
        <FormAlert message={error} />
        {p.new_count > 0 ? (
          <Button type="button" disabled={pending} onClick={() => confirm(step.input)}>
            {pending ? t("sch.creating") : t("fd.gen.confirm", { count: String(p.new_count) })}
          </Button>
        ) : (
          <p role="status" className="text-sm font-medium">
            {t(held.length > 0 ? "fd.gen.nothingHeld" : "fd.gen.nothing")}
          </p>
        )}
        <Button type="button" variant="outline" disabled={pending} onClick={() => setStep({ kind: "edit" })}>
          {t("fd.collect.change")}
        </Button>
      </Card>
    );
  }

  return (
    <Card>
      <form onSubmit={preview} noValidate className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fees.class")}
          <select
            value={chosen.id}
            onChange={(e) => {
              setClassId(e.target.value);
              setSectionId("");
              setExtras([]);
            }}
            className={fieldClass}
          >
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {chosen.sections.length > 0 ? (
          <label className="flex flex-col gap-1 text-sm font-medium">
            {t("acd.students.section")}
            <select value={sectionId} onChange={(e) => setSectionId(e.target.value)} className={fieldClass}>
              <option value="">{t("acd.students.allSections")}</option>
              {chosen.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fees.month")}
          <input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} className={fieldClass} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fd.gen.due")}
          <input type="date" value={due} min={today} onChange={(e) => setDue(e.target.value)} className={fieldClass} />
        </label>
        {chosen.extras.length > 0 ? (
          <fieldset className="flex flex-col">
            <legend className="text-sm font-medium">{t("fd.gen.extras")}</legend>
            {chosen.extras.map((h) => (
              <label key={h.id} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={extras.includes(h.id)}
                  onChange={(e) => setExtras(e.target.checked ? [...extras, h.id] : extras.filter((x) => x !== h.id))}
                />
                {h.name}
              </label>
            ))}
          </fieldset>
        ) : null}
        <FormAlert message={error} />
        <Button type="submit" disabled={pending}>
          {pending ? t("fd.gen.checking") : t("fd.gen.preview")}
        </Button>
      </form>
    </Card>
  );
}
