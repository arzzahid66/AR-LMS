"use client";

import { useEffect, useState, useTransition } from "react";
import { unstable_rethrow } from "next/navigation";
import type { components } from "@fss/api-client";
import { STATUS_TONE, StatusChips } from "@/components/roll-call/bits";
import { Button } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { saveSheet } from "@/lib/roll-call/actions";
import { STATUSES, hasEdits, records, statusFor, tally, unsavedCount, type Leave, type Picks, type Status } from "@/lib/roll-call/sheet";
import { cn } from "@/lib/utils";

type Sheet = components["schemas"]["Sheet"];

/** Everyone starts Present (only on screen) until saved. Read-only when the API says not editable. */
export function MarkingSheet({ sheet }: { sheet: Sheet }) {
  const t = getT();
  const [picks, setPicks] = useState<Picks>({});
  const [error, setError] = useState("");
  const [justSaved, setJustSaved] = useState(false);
  const [saving, startSaving] = useTransition();
  const { students, editable, marked } = sheet;
  const unsaved = unsavedCount(students, picks);
  const edited = editable && hasEdits(students, picks);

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

  if (students.length === 0) {
    return (
      <Card>
        <CardDescription>{t("att.noStudents")}</CardDescription>
      </Card>
    );
  }

  const save = () => {
    setError("");
    setJustSaved(false);
    startSaving(async () => {
      try {
        const result = await saveSheet({ section_id: sheet.section_id, date: sheet.date, records: records(students, picks) });
        if (result.ok) setJustSaved(true);
        else setError(result.error);
      } catch (e) {
        unstable_rethrow(e); // redirect to login
        setError(t("rc.err.offline")); // no connection: keep the taps on screen
      }
    });
  };

  // Approved leave and waiting requests are shown next to the child; only Save writes a mark.
  const name = (s: Sheet["students"][number]) => (
    <div className="min-w-0 break-words">
      <p className="font-medium">
        {s.roll_no !== null ? <span className="me-2 text-sm tabular-nums text-muted-foreground">{s.roll_no}</span> : null}
        {s.name}
      </p>
      {s.leave ? (
        <div id={`leave-${s.enrollment_id}`}>
          <LeaveHint leave={s.leave} saved={s.status} current={editable ? statusFor(s, picks) : s.status} />
        </div>
      ) : null}
    </div>
  );

  if (!editable) {
    return (
      <>
        <p className="rounded-md border border-dashed px-3 py-2 text-sm">{marked ? t("rc.readOnly") : t("rc.readOnlyUnmarked")}</p>
        <ul className="divide-y rounded-xl border">
          {students.map((s) => (
            <li key={s.enrollment_id} className="flex min-h-11 items-center justify-between gap-2 px-3 py-2">
              {name(s)}
              <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-medium", s.status ? STATUS_TONE[s.status] : "text-muted-foreground")}>
                {s.status ? t(`rc.status.${s.status}`) : t("rc.notMarked")}
              </span>
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <>
      <p className="text-xs text-muted-foreground">{t("rc.legend")}</p>
      <ul className="divide-y rounded-xl border">
        {students.map((s) => {
          const current = statusFor(s, picks);
          return (
            <li key={s.enrollment_id} className="flex flex-col gap-1.5 px-3 py-2 md:flex-row md:items-center md:justify-between">
              {name(s)}
              <div role="group" aria-label={s.name} aria-describedby={s.leave ? `leave-${s.enrollment_id}` : undefined} className="grid shrink-0 grid-cols-5 gap-1.5 md:w-72">
                {STATUSES.map((status) => (
                  <button
                    key={status}
                    type="button"
                    disabled={saving}
                    aria-pressed={current === status}
                    aria-label={`${t(`rc.status.${status}`)}: ${s.name}`}
                    onClick={() => {
                      setPicks((p) => ({ ...p, [s.enrollment_id]: status }));
                      setJustSaved(false);
                    }}
                    className={cn(
                      "min-h-11 rounded-md border text-sm font-semibold",
                      // Selected: a dark border too, so the state is clear in sunlight.
                      current === status ? cn(STATUS_TONE[status], "border-2 border-current") : "bg-background hover:bg-muted",
                    )}
                  >
                    {t(`rc.short.${status}`)}
                  </button>
                ))}
              </div>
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
          <StatusChips counts={tally(students, picks)} hideZero />
        </div>
        <p
          role="status"
          className={cn("rounded-md px-3 py-1 text-sm font-medium", unsaved > 0 ? "bg-warning text-warning-foreground" : "bg-success text-success-foreground")}
        >
          {!marked
            ? t(students.some((s) => !s.status && s.leave === "approved") ? "rc.state.notSavedLeave" : "rc.state.notSaved")
            : unsaved > 0
              ? t("rc.state.unsaved", { count: String(unsaved) })
              : justSaved
                ? t("att.saved")
                : t("rc.state.saved")}
        </p>
        <Button className="w-full" onClick={save} disabled={saving || unsaved === 0}>
          {saving
            ? t("rc.saving")
            : !marked
              ? t("att.save", { count: String(students.length) })
              : unsaved > 0
                ? t("att.saveChanges", { count: String(unsaved) })
                : t("att.noChanges")}
        </Button>
      </div>
    </>
  );
}

function LeaveHint({ leave, saved, current }: { leave: Leave; saved: Status | null; current: Status | null }) {
  const t = getT();
  if (leave === "pending") return <p className="text-xs font-medium text-muted-foreground">{t("lv.sheet.asked")}</p>;
  if (leave !== "approved") return null;
  if (saved && saved !== "LV" && current !== "LV") {
    return (
      <p className="rounded-md bg-warning px-2 py-1 text-xs font-medium text-warning-foreground">
        {t("lv.sheet.differs", { status: t(`rc.status.${saved}`) })}
      </p>
    );
  }
  return <span className="inline-block rounded-full border border-current px-2 py-0.5 text-xs font-medium">{t("lv.sheet.approved")}</span>;
}
