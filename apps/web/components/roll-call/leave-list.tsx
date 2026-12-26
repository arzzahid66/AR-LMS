"use client";

import { useActionState, useState, type FormEvent } from "react";
import type { components } from "@fss/api-client";
import { FormAlert } from "@/components/auth/form-bits";
import { LEAVE_TONE, leaveDays } from "@/components/roll-call/leave-bits";
import { Button } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { decideLeave } from "@/lib/leave/actions";
import { TEXT_MAX, noteSchema } from "@/lib/leave/rules";
import { cn } from "@/lib/utils";

type Item = components["schemas"]["LeaveRequest"];

// No connection to our own server: keep the page, the buttons and the typed note. Sending again is safe:
// if the first one was saved after all, the version no longer matches and the user is told.
async function decide(prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  try {
    return await decideLeave(prev, form);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error; // redirects and server faults go on
    return { error: getT()("lv.err.lostDecision"), values: { request_id: String(form.get("request_id")), name: String(form.get("name")) } };
  }
}

export function LeaveList({ items, today, canManage }: { items: Item[]; today: string; canManage: boolean }) {
  const t = getT();
  // One answer for the whole list, so "Approved" stays after the request has moved out of the filter.
  const [state, formAction, pending] = useActionState(decide, initialAuthState);
  const about = state.values?.request_id;
  const listed = items.some((i) => i.id === about);

  return (
    <>
      {items.length === 0 ? (
        <Card>
          <CardDescription>{t("lv.school.empty")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((item) => (
            <Request
              // key: a changed request starts afresh
              key={`${item.id}:${item.version}`}
              item={item}
              today={today}
              canManage={canManage}
              answer={about === item.id ? state : initialAuthState}
              action={formAction}
              pending={pending}
            />
          ))}
        </ul>
      )}
      <div className="sticky bottom-2 flex flex-col gap-2 empty:hidden">
        {state.done && !pending ? (
          <p role="status" className="rounded-md border bg-success px-3 py-2 text-sm font-medium text-success-foreground">
            {t(state.values?.decision === "rejected" ? "lv.school.rejected" : "lv.school.approved", { name: state.values?.name ?? "" })}
          </p>
        ) : null}
        {state.error && !listed ? <FormAlert message={`${state.values?.name ?? ""}: ${state.error}`} /> : null}
      </div>
    </>
  );
}

function Request({
  item,
  today,
  canManage,
  answer,
  action,
  pending,
}: {
  item: Item;
  today: string;
  canManage: boolean;
  answer: AuthFormState;
  action: (form: FormData) => void;
  pending: boolean;
}) {
  const t = getT();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState("");
  const open = item.can_decide && !answer.stale;
  const changing = item.status !== "pending";
  const noteId = `note-${item.id}`;
  const hidden = (decision: "approved" | "rejected") => (
    <>
      <input type="hidden" name="request_id" value={item.id} />
      <input type="hidden" name="version" value={item.version} />
      <input type="hidden" name="name" value={item.name} />
      <input type="hidden" name="decision" value={decision} />
    </>
  );
  const checkNote = (e: FormEvent) => {
    const parsed = noteSchema(t).safeParse(note);
    setNoteError(parsed.success ? "" : parsed.error.issues[0].message);
    if (!parsed.success) e.preventDefault();
  };

  return (
    <li>
      <Card className="flex flex-col gap-2" data-testid="leave-request">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold">
              <bdi>{item.name}</bdi>
            </p>
            <p className="text-sm text-muted-foreground">
              {[item.class_name === null ? t("pp.noClass") : t("pp.class", { class: item.class_name, section: item.section_name ?? "" }), item.admission_no].join(" · ")}
            </p>
          </div>
          <span className={cn("rounded-full px-2.5 py-1 text-sm font-semibold", LEAVE_TONE[item.status])}>{t(`lv.status.${item.status}`)}</span>
        </div>
        <p className="font-medium">{leaveDays(t, item)}</p>
        <p className="whitespace-pre-wrap text-sm">
          <bdi>{item.reason}</bdi>
        </p>
        {item.note ? (
          <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-sm">
            <span className="font-semibold">{t("lv.note")}: </span>
            <bdi>{item.note}</bdi>
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {t("lv.askedOn", { date: formatDateTime(item.asked_at) })}
          {item.decided_at ? ` · ${t("lv.answeredOn", { date: formatDateTime(item.decided_at) })}` : ""}
        </p>

        {canManage && item.own_child ? <p className="text-sm font-medium">{t("lv.own")}</p> : null}
        {canManage && !item.own_child && changing && item.status !== "withdrawn" && item.to_date < today ? (
          <p className="text-sm text-muted-foreground">{t("lv.err.passed")}</p>
        ) : null}
        <FormAlert message={answer.error} />
        {answer.stale ? (
          <Button type="button" variant="outline" className="self-start" onClick={() => window.location.reload()}>
            {t("lv.school.reload")}
          </Button>
        ) : null}

        {!open ? null : rejecting ? (
          <form action={action} onSubmit={checkNote} noValidate className="flex flex-col gap-2">
            {hidden("rejected")}
            <FormField id={noteId} label={t("lv.school.noteLabel")} hint={t("lv.school.noteHint")} error={noteError || answer.fields?.note}>
              <textarea
                name="note"
                dir="auto"
                rows={3}
                maxLength={TEXT_MAX}
                autoFocus
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className={cn(fieldClass, "py-2")}
                {...fieldAria(noteId, noteError || answer.fields?.note)}
              />
            </FormField>
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="flex-1" onClick={() => setRejecting(false)} disabled={pending}>
                {t("lv.school.cancel")}
              </Button>
              <Button type="submit" className="flex-1" disabled={pending}>
                {pending ? t("sch.saving") : t("lv.school.sendReject")}
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            {item.status !== "approved" ? (
              <form action={action} className="flex-1">
                {hidden("approved")}
                <Button type="submit" className="w-full" disabled={pending} aria-label={`${t(changing ? "lv.school.approveInstead" : "lv.school.approve")}: ${item.name}`}>
                  {t(changing ? "lv.school.approveInstead" : "lv.school.approve")}
                </Button>
              </form>
            ) : null}
            {item.status !== "rejected" ? (
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                disabled={pending}
                onClick={() => setRejecting(true)}
                aria-label={`${t(changing ? "lv.school.rejectInstead" : "lv.school.reject")}: ${item.name}`}
              >
                {t(changing ? "lv.school.rejectInstead" : "lv.school.reject")}
              </Button>
            ) : null}
          </div>
        )}
      </Card>
    </li>
  );
}
