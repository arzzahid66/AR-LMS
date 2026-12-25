"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getT } from "@/lib/i18n";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { scall } from "@/lib/school/api";
import { saveSchema, staffErrorKey } from "@/lib/staff-attendance/sheet";
import { isApiMode } from "@/lib/tenant";
import { writeProblemKey, writeSignal } from "@/lib/school/write";

export type StaffSaveResult = { ok: true } | { ok: false; error: string; needsReason?: boolean };

/** Save the changed rows of a branch's staff sheet. The API checks who may mark which branch and day. */
export async function saveStaffSheet(input: unknown): Promise<StaffSaveResult> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  const t = getT();
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("sch.err.generic") };
  const r = await scall((c) => c.PUT("/api/v1/attendance/staff/sheet", { body: parsed.data, signal: writeSignal() }));
  const refresh = () => revalidatePath("/admin/attendance", "layout");
  if (r.kind === "ok") {
    refresh();
    return { ok: true };
  }
  if (r.kind === "unavailable") return { ok: false, error: t(writeProblemKey(r, "rc.err.noAnswer")) };
  if (r.kind === "not_found") return { ok: false, error: t("sch.err.notFound") };
  const key = staffErrorKey(r.detail);
  // Send the latest records again; what was typed stays on screen (same branch and day).
  const stale = key === "sta.err.stale" || key === "sta.err.listChanged";
  if (stale) refresh();
  // needsReason: the day ended while the sheet was open. No refresh, or the page would move to the new day.
  return { ok: false, needsReason: key === "sta.err.reason", error: key ? t(key) : r.kind === "forbidden" ? t("sch.err.forbidden") : t("sch.err.generic") };
}
