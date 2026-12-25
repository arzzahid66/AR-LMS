"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { unstable_rethrow } from "next/navigation";
import type { components } from "@fss/api-client";
import { STATUS_TONE, StatusChips } from "@/components/roll-call/bits";
import { Button } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { getT, type Translate } from "@/lib/i18n";
import { STATUSES } from "@/lib/roll-call/sheet";
import { saveStaffSheet } from "@/lib/staff-attendance/actions";
import { duration } from "@/lib/staff-attendance/format";
import {
  allPresent,
  change,
  hasTimes,
  hhmm,
  isConflict,
  isDirty,
  problem,
  records,
  savedEdit,
  suggestedLate,
  valueFor,
  type Edit,
  type Edits,
  type StaffRow,
} from "@/lib/staff-attendance/sheet";
import { cn } from "@/lib/utils";

type Sheet = components["schemas"]["StaffSheet"];

const shiftText = (t: Translate, row: StaffRow) =>
  row.shift_start || row.shift_end ? t("sta.shift", { start: hhmm(row.shift_start) || "?", end: hhmm(row.shift_end) || "?" }) : null;

/** "08:10 to 14:00 · 5 min late · note" of a record. */
function summary(t: Translate, v: Edit, late: number | null, worked: number | null) {
  return [
    v.check_in || v.check_out ? t("sta.times", { in: v.check_in || "?", out: v.check_out || "?" }) : null,
    late ? t("sta.lateBy", { time: duration(t, late) }) : null,
    worked !== null ? t("sta.worked", { time: duration(t, worked) }) : null,
    v.note || null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function Person({ row }: { row: StaffRow }) {
  const t = getT();
  return (
    <div className="min-w-0">
      <p className="break-words font-medium">
        {row.name}
        {row.is_self ? <span className="ms-1 text-xs font-normal text-muted-foreground">{t("sta.you")}</span> : null}
      </p>
      <p className="break-words text-xs text-muted-foreground">{[row.employee_no, row.designation, shiftText(t, row)].filter(Boolean).join(" · ")}</p>
    </div>
  );
}

const markedBy = (t: Translate, row: StaffRow) => (row.marked_by_name ? t("sta.markedBy", { name: row.marked_by_name }) : null);

/** Nothing is marked until the office taps. Only changed people are sent. */
export function StaffSheetForm({ sheet, canManage }: { sheet: Sheet; canManage: boolean }) {
  const t = getT();
  const [edits, setEdits] = useState<Edits>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [reasonError, setReasonError] = useState(false);
  const [askedReason, setAskedReason] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [saving, startSaving] = useTransition();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const { staff, editable } = sheet;
  const needsReason = sheet.reason_required || askedReason;
  const dirty = staff.filter((r) => isDirty(r, edits));
  const conflicts = staff.filter((r) => isConflict(r, edits));
  const edited = editable && dirty.length > 0;
  const unmarked = staff.filter((r) => !valueFor(r, edits).status).length;

  useEffect(() => {
    if (!edited) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    // In-app links don't fire beforeunload. On window + capture: runs before Next's own link handler.
    const guardLink = (e: MouseEvent) => {
      const link = (e.target as Element).closest("a[href]");
      if (!link || e.ctrlKey || e.metaKey || e.shiftKey || window.confirm(t("rc.leaveUnsaved"))) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("click", guardLink, true);
    };
  }, [edited, t]);

  // With a long list, what needs an answer is usually far above the Save bar: bring it on screen.
  useEffect(() => {
    listRef.current?.querySelector("[data-conflict]")?.scrollIntoView({ block: "center" });
  }, [conflicts.length]);
  useEffect(() => {
    if (askedReason) reasonRef.current?.scrollIntoView({ block: "center" });
  }, [askedReason]);

  if (staff.length === 0) {
    return (
      <Card>
        <CardDescription>{t("sta.empty")}</CardDescription>
      </Card>
    );
  }

  if (!editable) {
    return (
      <>
        <p className="rounded-md border border-dashed px-3 py-2 text-sm">{canManage ? t("sta.readOnlyPast") : t("sta.readOnly")}</p>
        <ul className="divide-y rounded-xl border">
          {staff.map((r) => {
            const detail = [summary(t, savedEdit(r), r.late_minutes, r.worked_minutes), markedBy(t, r)].filter(Boolean).join(" · ");
            return (
              <li key={r.staff_id} className="flex flex-col gap-1 px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <Person row={r} />
                  <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-medium", r.status ? STATUS_TONE[r.status] : "text-muted-foreground")}>
                    {r.status ? t(`rc.status.${r.status}`) : t("rc.notMarked")}
                  </span>
                </div>
                {detail ? <p className="break-words text-xs text-muted-foreground">{detail}</p> : null}
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  const set = (row: StaffRow, patch: Partial<Edit>) => {
    setEdits((e) => change(row, e, patch));
    setJustSaved(false);
    setError("");
  };
  const drop = (row: StaffRow) => setEdits((e) => Object.fromEntries(Object.entries(e).filter(([id]) => id !== row.staff_id)));

  const save = () => {
    setError("");
    setJustSaved(false);
    for (const row of dirty) {
      const wrong = problem(valueFor(row, edits));
      if (wrong) return setError(t(`sta.problem.${wrong}`, { name: row.name }));
    }
    if (needsReason && !reason.trim()) {
      setReasonError(true);
      reasonRef.current?.focus();
      return setError(t("sta.err.reason"));
    }
    startSaving(async () => {
      try {
        const result = await saveStaffSheet({
          branch_id: sheet.branch_id,
          date: sheet.date,
          reason: needsReason ? reason.trim() : null,
          records: records(staff, edits),
        });
        if (result.ok) {
          setEdits({});
          setReason("");
          setJustSaved(true);
        } else {
          if (result.needsReason) setAskedReason(true);
          setError(result.error);
        }
      } catch (e) {
        unstable_rethrow(e); // redirect to login
        setError(t("rc.err.offline")); // no connection: keep what was typed
      }
    });
  };

  const counts = { P: 0, A: 0, L: 0, LV: 0, HD: 0 };
  for (const row of staff) {
    const status = valueFor(row, edits).status;
    if (status) counts[status]++;
  }

  return (
    <>
      {needsReason ? (
        <div className="flex flex-col gap-1">
          <label htmlFor="sta-reason" className="text-sm font-medium">
            {t("sta.reason")}
          </label>
          <textarea
            id="sta-reason"
            ref={reasonRef}
            rows={2}
            maxLength={500}
            value={reason}
            disabled={saving}
            aria-invalid={reasonError && !reason.trim() ? true : undefined}
            aria-describedby="sta-reason-hint"
            onChange={(e) => setReason(e.target.value)}
            className={cn(fieldClass, "py-2")}
          />
          <p id="sta-reason-hint" className="text-xs text-muted-foreground">
            {t("sta.reasonHint")}
          </p>
        </div>
      ) : null}
      <Button
        variant="outline"
        className="self-start"
        disabled={saving || unmarked === 0}
        onClick={() => {
          setEdits((e) => allPresent(staff, e));
          setJustSaved(false);
          setError("");
        }}
      >
        {t("sta.allPresent")}
      </Button>
      <p className="text-xs text-muted-foreground">{t("rc.legend")}</p>
      <ul ref={listRef} className="divide-y rounded-xl border">
        {staff.map((r) => {
          const v = valueFor(r, edits);
          const changed = isDirty(r, edits);
          const conflict = isConflict(r, edits);
          const late = suggestedLate(r, v);
          const times = hasTimes(v.status);
          const detail = changed ? "" : [summary(t, savedEdit(r), r.late_minutes, r.worked_minutes), markedBy(t, r)].filter(Boolean).join(" · ");
          const expanded = open[r.staff_id] ?? false;
          return (
            <li key={r.staff_id} data-testid="staff-row" className="flex flex-col gap-2 px-3 py-3">
              <div className="flex items-start justify-between gap-2">
                <Person row={r} />
                {changed ? <span className="shrink-0 rounded-full bg-warning px-2 py-0.5 text-xs font-medium text-warning-foreground">{t("sta.changed")}</span> : null}
              </div>
              <div role="group" aria-label={r.name} className="grid grid-cols-5 gap-1.5 md:max-w-80">
                {STATUSES.map((status) => (
                  <button
                    key={status}
                    type="button"
                    disabled={saving}
                    aria-pressed={v.status === status}
                    aria-label={`${t(`rc.status.${status}`)}: ${r.name}`}
                    onClick={() => set(r, { status })}
                    className={cn("min-h-11 rounded-md border text-sm font-semibold", v.status === status ? cn(STATUS_TONE[status], "border-2 border-current") : "bg-background hover:bg-muted")}
                  >
                    {t(`rc.short.${status}`)}
                  </button>
                ))}
              </div>
              {late !== null ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-warning px-3 py-1 text-sm text-warning-foreground">
                  <span>{t("sta.suggest", { time: duration(t, late) })}</span>
                  <Button variant="outline" className="bg-background text-foreground" disabled={saving} onClick={() => set(r, { status: "L" })}>
                    {t("sta.markLate")}
                    <span className="sr-only">: {r.name}</span>
                  </Button>
                </div>
              ) : null}
              {conflict ? (
                <div data-conflict role="group" aria-label={`${t("sta.conflict.title")}: ${r.name}`} className="flex flex-col gap-2 rounded-md border-2 border-danger-foreground/40 bg-danger p-2 text-sm text-danger-foreground">
                  <p className="break-words font-medium">
                    {t("sta.conflict.title")}: {r.status ? t(`rc.status.${r.status}`) : t("rc.notMarked")}
                    {[summary(t, savedEdit(r), r.late_minutes, null), markedBy(t, r)].filter(Boolean).map((x) => ` · ${x}`)}
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <Button variant="outline" className="h-auto whitespace-normal bg-background text-foreground" onClick={() => set(r, { base: r.version })}>
                      {t("sta.conflict.mine")}
                    </Button>
                    <Button variant="outline" className="h-auto whitespace-normal bg-background text-foreground" onClick={() => drop(r)}>
                      {t("sta.conflict.theirs")}
                    </Button>
                  </div>
                </div>
              ) : null}
              {detail ? <p className="break-words text-xs text-muted-foreground">{detail}</p> : null}
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={`more-${r.staff_id}`}
                onClick={() => setOpen((o) => ({ ...o, [r.staff_id]: !expanded }))}
                className="min-h-11 self-start text-sm font-medium underline"
              >
                {t("sta.more")}
                <span className="sr-only">: {r.name}</span>
              </button>
              {expanded ? (
                <div id={`more-${r.staff_id}`} className="flex flex-col gap-2">
                  {times ? (
                    <div className="grid grid-cols-2 gap-2">
                      {(["check_in", "check_out"] as const).map((field) => (
                        <label key={field} className="flex min-w-0 flex-col gap-1 text-sm font-medium">
                          {t(`sta.${field}`)}
                          <input
                            type="time"
                            value={v[field]}
                            disabled={saving}
                            onChange={(e) => set(r, { [field]: e.target.value })}
                            className={fieldClass}
                          />
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">{t("sta.noTimes")}</p>
                  )}
                  <label className="flex flex-col gap-1 text-sm font-medium">
                    {t("sta.note")}
                    <input type="text" value={v.note} maxLength={500} disabled={saving} onChange={(e) => set(r, { note: e.target.value })} className={fieldClass} />
                  </label>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {/* Sticky bottom bar: counts, state and Save stay on screen and in thumb reach on phones. */}
      <div className="sticky bottom-0 -mx-4 flex flex-col gap-1.5 border-t bg-background px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:-mx-6 md:px-6">
        {error ? (
          <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
            {error}
          </p>
        ) : null}
        <div aria-live="polite">
          <StatusChips counts={counts} hideZero />
        </div>
        <p role="status" className={cn("rounded-md px-3 py-1 text-sm font-medium", dirty.length > 0 ? "bg-warning text-warning-foreground" : "bg-muted text-foreground")}>
          {conflicts.length > 0
            ? t("sta.state.conflicts", { count: String(conflicts.length) })
            : dirty.length > 0
              ? t("rc.state.unsaved", { count: String(dirty.length) })
              : justSaved
                ? t("att.saved")
                : t("sta.state.clean", { count: String(unmarked) })}
        </p>
        <Button className="w-full" onClick={save} disabled={saving || dirty.length === 0 || conflicts.length > 0}>
          {saving ? t("rc.saving") : dirty.length > 0 ? t("att.saveChanges", { count: String(dirty.length) }) : t("att.noChanges")}
        </Button>
      </div>
    </>
  );
}
