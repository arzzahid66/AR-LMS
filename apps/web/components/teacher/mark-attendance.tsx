"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSchoolStore } from "@/components/admin/school-store";
import { ATTENDANCE_TONE } from "@/components/parent/attendance-badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import {
  TEACHER_STATUSES,
  UNDO_WINDOW_MS,
  counts,
  mark,
  saveAttendance,
  startDraft,
  undoMsLeft,
  undoSave,
  untouched,
  type Draft,
} from "@/lib/attendance";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { fullName, sectionLabel } from "@/lib/school";
import { cn } from "@/lib/utils";

/** Today's attendance for one section: everyone starts Present, tap A or L, confirm, Save, Undo for 5 minutes. */
export function MarkAttendance({ sectionId }: { sectionId?: string }) {
  const t = getT();
  const { data } = useSchoolStore();
  const assigned = data.session.teacher_section_ids;
  const current = sectionId && assigned.includes(sectionId) ? sectionId : assigned[0];

  if (!current) {
    return (
      <Card>
        <CardTitle>{t("teacher.noClassTitle")}</CardTitle>
        <CardDescription>{t("teacher.noClassBody")}</CardDescription>
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div>
        <h1 className="text-xl font-semibold">{t("att.title")}</h1>
        <p className="text-sm text-muted-foreground">{formatDate(data.today)}</p>
      </div>
      {assigned.length > 1 ? (
        <nav aria-label={t("att.classes")} className="flex gap-2 overflow-x-auto">
          {assigned.map((id) => (
            <Link
              key={id}
              href={`/teacher/attendance?section=${id}`}
              aria-current={id === current ? "page" : undefined}
              className={cn(
                "flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium",
                id === current ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
              )}
            >
              {sectionLabel(data, id)}
            </Link>
          ))}
        </nav>
      ) : null}
      {/* key: a fresh draft per section */}
      <SectionSheet key={current} sectionId={current} />
    </div>
  );
}

function SectionSheet({ sectionId }: { sectionId: string }) {
  const t = getT();
  const { data, role, newId, updateAttendance } = useSchoolStore();
  const students = data.students
    .filter((s) => s.section_id === sectionId && s.status === "active")
    .sort((a, b) => fullName(a).localeCompare(fullName(b)));
  const ids = students.map((s) => s.id);

  const [{ draft, isCorrection }, setSheet] = useState(() => startDraft(data, ids, data.today));
  const [confirming, setConfirming] = useState(false);
  const [undone, setUndone] = useState(false);
  const setDraft = (d: Draft) => setSheet((s) => ({ ...s, draft: d }));

  const pending = untouched(draft);
  const c = counts(draft);
  const changedCount = isCorrection ? ids.filter((id) => data.attendance.find((r) => r.student_id === id && r.date === data.today)?.status !== draft[id].status).length : ids.length;
  const lastSave = data.attendance_saves.filter((s) => s.section_id === sectionId && s.date === data.today && !s.undone).at(-1);

  const save = (confirmedDefaults: boolean) => {
    const result = saveAttendance(data, { sectionId, date: data.today, draft, confirmedDefaults, markedBy: role, at: new Date(), newId: () => newId("att") });
    updateAttendance(() => result.ledger);
    setSheet(startDraft(result.ledger, ids, data.today));
    setConfirming(false);
    setUndone(false);
  };
  const onSave = () => (pending.length > 0 && !isCorrection ? setConfirming(true) : save(false));
  const undo = () => {
    if (!lastSave) return;
    const next = undoSave(data, lastSave.id, new Date());
    updateAttendance(() => next);
    setSheet(startDraft(next, ids, data.today));
    setUndone(true);
  };

  if (students.length === 0) {
    return (
      <Card>
        <CardDescription>{t("att.noStudents")}</CardDescription>
      </Card>
    );
  }

  return (
    <>
      {isCorrection && !lastSave ? (
        <p className="rounded-md border border-dashed px-3 py-2 text-sm">{t("att.alreadySaved")}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
        {TEACHER_STATUSES.map((s) => (
          <span key={s} className={cn("rounded-full px-2.5 py-1 font-medium", ATTENDANCE_TONE[s])}>
            {t(`att.status.${s}`)}: {c[s]}
          </span>
        ))}
      </div>
      {pending.length > 0 ? (
        <Button variant="outline" className="self-start" onClick={() => setDraft(Object.fromEntries(ids.map((id) => [id, { ...draft[id], touched: true }])))}>
          {t("att.confirmAllPresent", { count: String(pending.length) })}
        </Button>
      ) : null}
      <p className="text-xs text-muted-foreground">{t("att.legend")}</p>

      <ul className="divide-y rounded-xl border">
        {students.map((s) => {
          const m = draft[s.id];
          return (
            <li key={s.id} className="flex items-center gap-2 px-3 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{fullName(s)}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {s.admission_no} · {m.touched ? t(`att.status.${m.status}`) : t("att.notTapped")}
                </p>
              </div>
              <div role="group" aria-label={fullName(s)} className="flex shrink-0 gap-1">
                {TEACHER_STATUSES.map((status) => {
                  const on = m.status === status;
                  return (
                    <button
                      key={status}
                      type="button"
                      aria-pressed={on}
                      aria-label={`${t(`att.status.${status}`)}: ${fullName(s)}`}
                      onClick={() => setDraft(mark(draft, s.id, status))}
                      className={cn(
                        "size-11 rounded-md border text-sm font-semibold",
                        // Selected: border in the dark text colour, so the state is clear in sunlight (tint alone is ~1.1:1).
                        on ? cn(ATTENDANCE_TONE[status], "border-2 border-current", !m.touched && "opacity-60") : "bg-background hover:bg-muted",
                      )}
                    >
                      {t(`att.short.${status}`)}
                    </button>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>

      {/* Sticky bottom bar: thumb reach on phones. The saved/Undo panel lives here too, so it stays
          on screen after saving a long class (the teacher is scrolled to the bottom). */}
      <div className="sticky bottom-0 -mx-4 flex flex-col gap-2 border-t bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:-mx-6 md:px-6">
        {lastSave ? <SavedPanel saveId={lastSave.id} onUndo={undo} /> : null}
        {undone ? (
          <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
            {t("att.undone")}
          </p>
        ) : null}
        {confirming ? (
          <div role="group" aria-label={t("att.confirmTitle")} className="flex flex-col gap-2">
            <p className="text-sm font-medium">{t("att.confirmBody", { count: String(pending.length) })}</p>
            <p className="text-xs text-muted-foreground">
              {pending.map((id) => fullName(students.find((s) => s.id === id)!)).join(", ")}
            </p>
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => setConfirming(false)}>
                {t("att.checkAgain")}
              </Button>
              <Button className="flex-1" onClick={() => save(true)}>
                {t("att.confirmSave")}
              </Button>
            </div>
          </div>
        ) : (
          <Button className="w-full" onClick={onSave} disabled={isCorrection && changedCount === 0}>
            {isCorrection
              ? changedCount === 0
                ? t("att.noChanges")
                : t("att.saveChanges", { count: String(changedCount) })
              : t("att.save", { count: String(ids.length) })}
          </Button>
        )}
      </div>
    </>
  );
}

function SavedPanel({ saveId, onUndo }: { saveId: string; onUndo: () => void }) {
  const t = getT();
  const { data } = useSchoolStore();
  const save = data.attendance_saves.find((s) => s.id === saveId)!;
  const [now, setNow] = useState(() => new Date());
  const left = undoMsLeft(save, now);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [left]);

  const isUpdate = save.before.length > 0;
  const minutes = String(Math.floor(UNDO_WINDOW_MS / 60000));
  const leftText = `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, "0")}`;
  return (
    <div role="status" className="flex flex-col gap-2 rounded-md bg-success px-3 py-2 text-sm text-success-foreground">
      <p className="font-medium">{isUpdate ? t("att.savedUpdate", { count: String(save.student_ids.length) }) : t("att.saved")}</p>
      <p>{left > 0 ? t("att.notifyAfter", { minutes }) : t("att.notified")}</p>
      {left > 0 ? (
        <Button variant="outline" className="self-start bg-background text-foreground" onClick={onUndo}>
          {t("att.undo", { left: leftText })}
        </Button>
      ) : null}
    </div>
  );
}
