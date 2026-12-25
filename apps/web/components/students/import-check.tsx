"use client";

import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ActionButton } from "@/components/school/action-button";
import { Pill } from "@/components/school/bits";
import { Joined } from "@/components/students/bits";
import { Figure, ImportSummary } from "@/components/students/import-bits";
import { PlanNotice } from "@/components/students/plan-notice";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { formatCount, formatDateTime } from "@/lib/format";
import { getT, type Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";
import {
  FILTERS,
  afterSave,
  changedRows,
  importPlan,
  matchesFilter,
  pageOf,
  reasonKey,
  stillAsked,
  withChoice,
  type Choice,
  type Filter,
  type Pending,
  type Report,
  type Row,
} from "@/lib/students/import";
import { discardImport, reloadImport, runImport, saveImportDecisions, type ImportResult } from "@/lib/students/import-actions";

const empty = (pending: Pending) => Object.keys(pending).length === 0;

/** A server action whose answer never arrives counts as "we don't know". */
async function ask(call: () => Promise<ImportResult>): Promise<ImportResult> {
  try {
    return await call();
  } catch (error) {
    unstable_rethrow(error); // redirect to login
    return { kind: "lost" };
  }
}

type Notice = { tone: "warn" | "lost"; text: string; changed?: number[] } | null;

/** The check of an open import: totals, rows with reasons, decisions, then the import itself. */
export function ImportCheck({ initial }: { initial: Report }) {
  const t = getT();
  const id = initial.id;
  const [report, setReport] = useState(initial);
  const [pending, setPending] = useState<Pending>({});
  const [saving, setSaving] = useState(false);
  const [unsaved, setUnsaved] = useState<MessageKey | null>(null); // why the last save was not made
  const [filter, setFilter] = useState<Filter>("all");
  const [toDecide, setToDecide] = useState<ReadonlySet<number>>(new Set());
  const [page, setPage] = useState(1);
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [gone, setGone] = useState(false);
  const queue = useRef<Pending>({});
  const sending = useRef(false);
  const busy = useRef(false); // a second tap before the button is redrawn must not import twice
  const listTop = useRef<HTMLDivElement>(null);
  const confirmBox = useRef<HTMLDivElement>(null);
  const noticeBox = useRef<HTMLDivElement>(null);

  const keep = (next: Pending) => {
    queue.current = next;
    setPending(next);
  };

  // One save at a time, always with everything still unconfirmed, so a lost connection loses nothing.
  const flush = async () => {
    if (sending.current || empty(queue.current)) return;
    sending.current = true;
    setSaving(true);
    setUnsaved(null);
    while (!empty(queue.current)) {
      const sent = queue.current;
      const result = await ask(() => saveImportDecisions(id, sent));
      if (result.kind === "ok") {
        setReport(result.report);
        keep(afterSave(queue.current, sent));
      } else if (result.kind === "refused" && result.report) {
        setReport(result.report);
        const left = result.report.status === "checked" ? stillAsked(queue.current, result.report.rows) : {};
        const dropped = JSON.stringify(left) !== JSON.stringify(queue.current);
        keep(left);
        setNotice({ tone: "warn", text: t(result.reason === "unknownRow" ? "imp.refused.unknownRow" : "imp.choicesChanged") });
        if (!dropped) {
          setUnsaved("imp.unsavedWhy");
          break;
        }
      } else {
        if (result.kind === "gone") setGone(true);
        else setUnsaved(result.kind === "busy" ? `imp.busy.${result.why}` : "imp.unsavedWhy");
        break;
      }
    }
    sending.current = false;
    setSaving(false);
  };

  const choose = (n: number, choice: Choice) => {
    keep(withChoice(queue.current, n, choice));
    setConfirming(false);
    void flush();
  };

  const waiting = Object.keys(pending).length;
  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  });
  useEffect(() => {
    const retry = () => void flushRef.current();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, []);
  useEffect(() => {
    if (waiting === 0) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [waiting]);
  useEffect(() => {
    if (confirming) confirmBox.current?.scrollIntoView({ block: "nearest" });
  }, [confirming]);
  // What happened to the import is written above the buttons: bring it onto a small screen.
  useEffect(() => {
    noticeBox.current?.scrollIntoView({ block: "nearest" });
  }, [notice]);

  const show = (next: Report) => {
    setNotice({ tone: "warn", text: t("imp.refused.changed"), changed: changedRows(report.rows, next.rows) });
    setReport(next);
  };

  const run = async () => {
    if (busy.current || !report.token) return;
    busy.current = true;
    setRunning(true);
    setNotice(null);
    const result = await ask(() => runImport(id, report.token!));
    if (result.kind === "ok") setReport(result.report);
    else if (result.kind === "gone") setGone(true);
    else if (result.kind === "lost") setNotice({ tone: "lost", text: t("imp.lost") });
    // Turned away before it started: the confirmation stays open, its button is the retry.
    else if (result.kind === "busy") setNotice({ tone: "warn", text: t(`imp.run.${result.why}`) });
    else if (result.report) {
      if (result.report.status !== "checked") setReport(result.report);
      else if (result.reason === "changed") show(result.report);
      else {
        setReport(result.report);
        setNotice({ tone: "warn", text: t(`imp.refused.${result.reason}`) });
      }
    } else setNotice({ tone: "warn", text: t(`imp.refused.${result.reason}`) });
    if (result.kind !== "busy") setConfirming(false);
    setRunning(false);
    busy.current = false;
  };

  const checkAgain = async () => {
    if (busy.current) return;
    busy.current = true;
    setRunning(true);
    const result = await ask(() => reloadImport(id));
    if (result.kind === "gone") setGone(true);
    // Said again in other words, so that the tap is seen to have done something.
    else if (result.kind === "lost") setNotice({ tone: "lost", text: t("imp.lostStill") });
    else if (result.kind === "busy") setNotice({ tone: "lost", text: t(`imp.busy.${result.why}`) });
    else if (result.kind === "ok") {
      setReport(result.report);
      setNotice(result.report.status === "checked" ? { tone: "warn", text: t("imp.notImported") } : null);
    }
    setRunning(false);
    busy.current = false;
  };

  if (report.status === "imported" && report.summary) return <ImportSummary summary={report.summary} />;
  if (gone || report.status !== "checked" || !report.totals) {
    return (
      <Card role="alert" className="flex flex-col gap-3">
        <p className="text-sm">{t("imp.closed")}</p>
        <Link href="/admin/students/import" className={buttonVariants()}>
          {t("imp.done.another")}
        </Link>
      </Card>
    );
  }

  const totals = report.totals;
  const counts: Record<Filter, number> = { all: totals.rows, errors: totals.errors, duplicates: totals.duplicates, undecided: totals.undecided, ready: totals.ready };
  const shown = report.rows.filter((r) => (filter === "undecided" ? toDecide.has(r.n) : matchesFilter(r, filter)));
  const view = pageOf(shown, page);
  const plan = importPlan(report.rows);
  const changed = new Set(notice?.changed);
  const canImport = totals.undecided === 0 && totals.to_import > 0 && waiting === 0 && !saving;

  const pick = (next: Filter) => {
    // "To decide" keeps the rows it started with, so a card does not vanish under the finger.
    if (next === "undecided") setToDecide(new Set(report.rows.filter((r) => matchesFilter(r, next)).map((r) => r.n)));
    setFilter(next);
    setPage(1);
  };
  const turn = (to: number) => {
    setPage(to);
    listTop.current?.scrollIntoView({ block: "start" });
  };
  const pager =
    view.pages > 1 ? (
      <nav aria-label={t("imp.pages")} className="flex items-center justify-between gap-2">
        <Button type="button" variant="outline" disabled={view.page === 1} onClick={() => turn(view.page - 1)}>
          {t("acd.students.prev")}
        </Button>
        <span className="text-center text-sm text-muted-foreground">{t("acd.students.page", { page: String(view.page), pages: String(view.pages) })}</span>
        <Button type="button" variant="outline" disabled={view.page === view.pages} onClick={() => turn(view.page + 1)}>
          {t("acd.students.next")}
        </Button>
      </nav>
    ) : null;

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <CardTitle>{t("imp.result")}</CardTitle>
        <dl className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <Figure label={t("imp.total.rows")} value={totals.rows} />
          <Figure label={t("imp.total.ready")} value={totals.ready} />
          <Figure label={t("imp.total.errors")} value={totals.errors} />
          <Figure label={t("imp.total.duplicates")} value={totals.duplicates} />
        </dl>
        <p className="text-sm font-medium" aria-live="polite">
          {t("imp.total.willImport", { count: formatCount(totals.to_import), undecided: formatCount(totals.undecided), skipped: formatCount(totals.skipped) })}
        </p>
        <PlanNotice usage={report.plan} />
        {report.hiddenLimited ? <p className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">{t("imp.hiddenLimited")}</p> : null}
        {totals.errors > 0 ? (
          <>
            <a href={`/admin/students/import/${id}/errors`} className={buttonVariants({ variant: "outline" })}>
              {t("imp.errorsCsv")}
            </a>
            <p className="text-xs text-muted-foreground">{t("imp.errorsCsvHint")}</p>
          </>
        ) : null}
        {report.expiresAt ? <p className="text-xs text-muted-foreground">{t("imp.expires", { when: formatDateTime(report.expiresAt) })}</p> : null}
      </Card>

      <div ref={listTop} className="flex scroll-mt-16 flex-wrap gap-2" role="group" aria-label={t("imp.filter")}>
        {FILTERS.filter((f) => f !== "undecided" || totals.undecided > 0 || filter === f).map((f) => (
          <Button key={f} type="button" variant={filter === f ? "default" : "outline"} aria-pressed={filter === f} onClick={() => pick(f)}>
            {t(`imp.filter.${f}`)} ({formatCount(counts[f])})
          </Button>
        ))}
      </div>

      {shown.length === 0 ? <Card className="text-sm">{t("imp.noRows")}</Card> : null}
      {pager}
      <ul className="flex flex-col gap-2">
        {view.items.map((row) => (
          <RowCard key={row.n} row={row} choice={pending[row.n]} changed={changed.has(row.n)} disabled={running} onChoose={choose} t={t} />
        ))}
      </ul>
      {pager}

      {waiting > 0 ? (
        <div role="status" className="sticky bottom-2 z-10 flex flex-col gap-2 rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground shadow">
          {unsaved && unsaved !== "imp.unsavedWhy" ? <p>{t(unsaved)}</p> : null}
          <p>{unsaved ? t("imp.unsaved", { count: formatCount(waiting) }) : t("imp.savingChoices")}</p>
          {unsaved ? (
            <Button type="button" variant="outline" className="text-foreground" onClick={() => void flush()}>
              {t("imp.saveAgain")}
            </Button>
          ) : null}
        </div>
      ) : null}

      <Card className="flex flex-col gap-3">
        <CardTitle>{t("imp.import")}</CardTitle>
        {notice ? (
          <div ref={noticeBox} role="alert" className="flex flex-col gap-2 rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
            <p>{notice.text}</p>
            {notice.changed && notice.changed.length > 0 ? (
              <p className="break-words">{t("imp.changedRows", { rows: notice.changed.slice(0, 20).join(", "), count: formatCount(notice.changed.length) })}</p>
            ) : null}
            {notice.tone === "lost" ? (
              <Button type="button" variant="outline" className="text-foreground" disabled={running} onClick={() => void checkAgain()}>
                {t("imp.checkAgain")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {totals.undecided > 0 ? <p className="text-sm">{t("imp.decideFirst", { count: formatCount(totals.undecided) })}</p> : null}
        {totals.to_import === 0 && totals.undecided === 0 ? <p className="text-sm">{t("imp.refused.nothing")}</p> : null}
        {confirming ? (
          <div ref={confirmBox} className="flex flex-col gap-3">
            <p className="text-sm font-medium">{t("imp.confirm.title")}</p>
            <ul className="list-disc ps-5 text-sm">
              <li>{t("imp.confirm.students", { count: formatCount(plan.students) })}</li>
              <li>{t("imp.confirm.inClasses", { count: formatCount(plan.inClasses) })}</li>
              <li>{t("imp.confirm.newFamilies", { count: formatCount(plan.newFamilies) })}</li>
              <li>{t("imp.confirm.oldFamilies", { count: formatCount(plan.existingFamilies) })}</li>
              <li>{t("imp.confirm.left", { errors: formatCount(totals.errors), skipped: formatCount(totals.skipped) })}</li>
            </ul>
            {totals.errors > 0 ? <p className="text-sm">{t("imp.confirm.errorsGone")}</p> : null}
            <Button type="button" disabled={running || !canImport} aria-busy={running} onClick={() => void run()}>
              {running ? <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null}
              {running ? t("imp.importing") : t("imp.confirm.yes", { count: formatCount(plan.students) })}
            </Button>
            <Button type="button" variant="outline" disabled={running} onClick={() => setConfirming(false)}>
              {t("imp.confirm.no")}
            </Button>
            {running ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t("imp.wait")}
              </p>
            ) : null}
          </div>
        ) : (
          <Button type="button" disabled={!canImport || running} onClick={() => setConfirming(true)}>
            {t("imp.importCount", { count: formatCount(totals.to_import) })}
          </Button>
        )}
        {running ? null : <ActionButton action={discardImport} fields={{ import_id: id }} label={t("imp.discard")} confirm lostMessage="sch.err.unavailable" />}
      </Card>
    </div>
  );
}

const TONE = { ready: "good", error: "warn", duplicate: "muted" } as const;

function Choose({ legend, name, value, options, disabled, onChange }: { legend: string; name: string; value: string; options: [string, string][]; disabled: boolean; onChange: (v: string) => void }) {
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map(([key, label]) => (
          <label key={key} className="flex min-h-11 items-center gap-2 rounded-md border bg-background px-3 text-sm has-checked:border-primary has-checked:bg-primary/10">
            <input type="radio" name={name} value={key} checked={value === key} disabled={disabled} onChange={() => onChange(key)} className="size-4 shrink-0" />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function RowCard({ row, choice, changed, disabled, onChoose, t }: { row: Row; choice?: Choice; changed: boolean; disabled: boolean; onChoose: (n: number, c: Choice) => void; t: Translate }) {
  const decision = choice?.duplicate ?? row.decision;
  const join = choice?.join_family ?? row.family.join;
  const { suggestion, kind, family_no: familyNo, with_rows: withRows = [] } = row.family;
  const facts = [row.klass, row.dob, row.guardian, row.phone].filter(Boolean);
  const others = withRows.slice(0, 10).join(", ");
  return (
    <li className="flex flex-col gap-2 rounded-xl border bg-card p-3 text-sm shadow-sm" data-row={row.n}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 break-words font-semibold">
          {t("imp.row", { row: String(row.n) })} · {row.name || t("imp.noName")}
        </p>
        <span className="flex gap-1">
          {changed ? <Pill tone="warn">{t("imp.changed")}</Pill> : null}
          <Pill tone={TONE[row.status]}>{t(`imp.status.${row.status}`)}</Pill>
        </span>
      </div>
      {facts.length > 0 ? (
        <p className="break-words text-xs text-muted-foreground">
          <Joined parts={facts} />
        </p>
      ) : null}

      {row.issues.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {row.issues.map((issue, i) => {
            const key = reasonKey(issue);
            return (
              <li key={i} className="break-words rounded-md bg-danger px-2 py-1 text-danger-foreground">
                <span className="font-medium">{t("imp.column", { column: issue.column })}</span> {key ? t(key) : issue.message}
                {issue.value ? <span className="block text-xs">{t("imp.inFile", { value: issue.value })}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {row.matches.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {row.matches.map((m, i) => (
            <li key={i} className="break-words rounded-md bg-muted px-2 py-1">
              {m.visible === false
                ? t("imp.match.hidden")
                : m.row_no != null
                  ? t("imp.match.row", { row: String(m.row_no) })
                  : t("imp.match.student", { name: m.name ?? "", no: m.admission_no ?? "" })}
              {/* "hidden": the API gives no reason for a student this user may not see. */}
              {m.reason === "hidden" ? null : <span className="block text-xs text-muted-foreground">{t(`imp.match.${m.reason}`)}</span>}
            </li>
          ))}
        </ul>
      ) : null}

      {row.status === "duplicate" ? (
        <Choose
          legend={t("imp.decide")}
          name={`dup-${row.n}`}
          value={decision ?? ""}
          options={[
            ["skip", t("imp.decide.skip")],
            ["new", t("imp.decide.new")],
          ]}
          disabled={disabled}
          onChange={(v) => onChoose(row.n, { duplicate: v === "skip" ? "skip" : "new" })}
        />
      ) : null}

      {suggestion && row.status !== "error" ? (
        <Choose
          legend={suggestion.family_no ? t("imp.family.askFamily", { no: suggestion.family_no }) : t("imp.family.askRow", { row: String(suggestion.row_no) })}
          name={`fam-${row.n}`}
          value={join ? "yes" : "no"}
          options={[
            ["yes", t("imp.family.yes")],
            ["no", t("imp.family.no")],
          ]}
          disabled={disabled}
          onChange={(v) => onChoose(row.n, { join_family: v === "yes" })}
        />
      ) : null}

      {kind === "existing" && familyNo ? <p className="text-xs text-muted-foreground">{t("imp.family.existing", { no: familyNo })}</p> : null}
      {kind === "new" && withRows.length > 0 ? <p className="break-words text-xs text-muted-foreground">{t("imp.family.withRows", { rows: others })}</p> : null}
    </li>
  );
}
