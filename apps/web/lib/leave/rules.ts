// Leave requests: the form rules (same as the API's) and the API's refusals in plain words. Pure.
// The window of days a parent may ask for always comes from the API (`earliest` / `latest`).
import { z } from "zod";
import type { components } from "@fss/api-client";
import type { Translate } from "@/lib/i18n";
import { isoDate } from "@/lib/roll-call/sheet";
import type { MessageKey } from "@/messages/en";

export type LeaveStatus = components["schemas"]["MyLeaveRequest"]["status"];
export const LEAVE_STATUSES: readonly LeaveStatus[] = ["pending", "approved", "rejected", "withdrawn"];
export const statusParam = (v: string | undefined) => LEAVE_STATUSES.find((s) => s === v);

export const REASON_MIN = 3;
export const TEXT_MAX = 500;
// The API counts characters (code points), not UTF-16 units.
const length = (v: string) => Array.from(v).length;

/** First to last day, both counted. */
export const dayCount = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

export type Window = { earliest: string; latest: string; maxDays: number };

/** `window` is checked in the browser for an instant answer; the API checks it again. */
export function askSchema(t: Translate, window?: Window) {
  const day = z.string().refine((v) => isoDate(v) !== undefined, t("lv.err.day"));
  return z
    .object({
      from_date: day,
      to_date: day,
      reason: z
        .string()
        .trim()
        .refine((v) => length(v) >= REASON_MIN, t("lv.err.reasonShort"))
        .refine((v) => length(v) <= TEXT_MAX, t("lv.err.tooLong"))
        .refine((v) => !v.includes("\0"), t("sch.err.generic")),
    })
    .superRefine((v, ctx) => {
      const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
      if (v.to_date < v.from_date) return bad("to_date", t("lv.err.order"));
      if (!window) return;
      if (v.from_date < window.earliest || v.from_date > window.latest) bad("from_date", t("lv.err.range"));
      if (v.to_date > window.latest) bad("to_date", t("lv.err.range"));
      else if (dayCount(v.from_date, v.to_date) > window.maxDays) bad("to_date", t("lv.err.long", { days: String(window.maxDays) }));
    });
}

/** The note the parent reads when the school rejects. */
export const noteSchema = (t: Translate) =>
  z
    .string()
    .trim()
    .refine((v) => length(v) >= 1, t("lv.err.note"))
    .refine((v) => length(v) <= TEXT_MAX, t("lv.err.tooLong"));

/** A refused new request. */
export function askErrorKey(status: number, detail: string): MessageKey {
  if (status === 429) return "lv.err.dayLimit";
  if (status === 403) return "lv.err.off";
  if (status === 404) return "sch.err.notFound";
  if (detail.includes("overlap")) return "lv.err.overlap";
  if (detail.includes("too many requests are waiting")) return "lv.err.waiting";
  if (detail.includes("cannot be asked")) return "lv.err.cannot";
  if (detail.startsWith("choose days")) return "lv.err.range";
  return "sch.err.generic";
}

/** A refused decision. `reload`: what is on the screen is no longer true. */
export function decideError(status: number, detail: string): { key: MessageKey; reload: boolean } {
  if (status === 403) return detail.includes("own child") ? { key: "lv.own", reload: true } : { key: "sch.err.forbidden", reload: true };
  if (status === 404) return { key: "lv.err.gone", reload: true };
  if (detail.includes("changed by someone else")) return { key: "lv.err.stale", reload: true };
  if (detail.includes("withdrew")) return { key: "lv.err.withdrawn", reload: true };
  if (detail.includes("last day has passed")) return { key: "lv.err.passed", reload: true };
  if (detail.includes("not enrolled")) return { key: "lv.err.notEnrolled", reload: true };
  if (detail.includes("overlap")) return { key: "lv.err.schoolOverlap", reload: false };
  return { key: "sch.err.generic", reload: false };
}
