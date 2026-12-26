"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { attendanceErrorKey } from "@/lib/roll-call/errors";
import { undoSchema } from "@/lib/roll-call/undo";
import { saveSchema } from "@/lib/roll-call/sheet";
import { scall } from "@/lib/school/api";
import { isApiMode } from "@/lib/tenant";
import { writeProblemKey, writeSignal } from "@/lib/school/write";

/** The school's undo window for parent alerts. The API checks the settings right. */
export async function saveUndoMinutes(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  const t = getT();
  const value = String(formData.get("undo_minutes") ?? "");
  const parsed = undoSchema(t).safeParse({ undo_minutes: value });
  const values = { undo_minutes: value };
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const r = await scall((c) => c.PUT("/api/v1/attendance/alerts/settings", { body: { undo_minutes: Number(parsed.data.undo_minutes) }, signal: writeSignal() }));
  if (r.kind === "ok") {
    revalidatePath("/admin/attendance");
    return { done: true, values };
  }
  if (r.kind === "unavailable") return { error: t(writeProblemKey(r)), values };
  return { error: t(r.kind === "forbidden" ? "sch.err.forbidden" : "sch.err.generic"), values };
}

export type SaveResult = { ok: true } | { ok: false; error: string };

/** Save a whole section sheet (API mode only). The API checks who may mark which section and day. */
export async function saveSheet(input: unknown): Promise<SaveResult> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  const t = getT();
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("sch.err.generic") };
  const { section_id, date, records } = parsed.data;
  const r = await scall((c) =>
    c.PUT("/api/v1/attendance/sections/{section_id}", { params: { path: { section_id } }, body: { date, records }, signal: writeSignal() }),
  );
  const refresh = () => {
    revalidatePath("/teacher", "layout");
    revalidatePath("/admin/attendance", "layout");
  };
  if (r.kind === "ok") {
    refresh();
    return { ok: true };
  }
  if (r.kind === "unavailable") return { ok: false, error: t(writeProblemKey(r, "rc.err.noAnswer")) };
  if (r.kind === "not_found") return { ok: false, error: t("sch.err.notFound") };
  const key = attendanceErrorKey(r.detail);
  // Send the list again without that student; the taps on screen are kept (same section and day).
  if (key === "rc.err.markedElsewhere") refresh();
  return { ok: false, error: key ? t(key) : r.kind === "forbidden" ? t("sch.err.forbidden") : t("sch.err.generic") };
}
