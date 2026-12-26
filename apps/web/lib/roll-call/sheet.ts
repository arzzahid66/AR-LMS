// Pure logic for the API-mode attendance screens. A status the API returns as null is "not marked":
// the marking sheet shows it as Present until saved, read-only screens show it as not marked (never Absent).
import { z } from "zod";
import type { components } from "@fss/api-client";

// Same shape as UUID_RE in lib/school/api.ts, which is server-only and can't be imported by client code.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Status = components["schemas"]["Record"]["status"];
export const STATUSES: readonly Status[] = ["P", "A", "L", "LV", "HD"];

export type Leave = components["schemas"]["SheetStudent"]["leave"];
type Row = { enrollment_id: string; status: Status | null; leave?: Leave };
/** What the user tapped on this screen, by enrollment id. */
export type Picks = Record<string, Status>;

/** What an untouched row shows: the saved mark, else Leave for an approved leave, else Present. Nothing is saved by it. */
const shown = (row: Row): Status => row.status ?? (row.leave === "approved" ? "LV" : "P");

export const statusFor = (row: Row, picks: Picks): Status => picks[row.enrollment_id] ?? shown(row);

export function tally(rows: Row[], picks: Picks): Record<Status, number> {
  const out: Record<Status, number> = { P: 0, A: 0, L: 0, LV: 0, HD: 0 };
  for (const row of rows) out[statusFor(row, picks)]++;
  return out;
}

/** Marks that saving would write: every student never saved, plus saved ones that now differ. */
export const unsavedCount = (rows: Row[], picks: Picks) => rows.filter((r) => statusFor(r, picks) !== r.status).length;

/** True when a tap would be lost by leaving the page. */
export const hasEdits = (rows: Row[], picks: Picks) => rows.some((r) => statusFor(r, picks) !== shown(r));

/** The whole sheet, as the API wants it. */
export const records = (rows: Row[], picks: Picks) => rows.map((r) => ({ enrollment_id: r.enrollment_id, status: statusFor(r, picks) }));

/** A real calendar date in ISO form, or undefined (so a bad `?date=` falls back to today). */
export function isoDate(value: string | undefined): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value) ? value : undefined;
}

export const isoMonth = (value: string | undefined) => (value && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value) ? value : undefined);

export const saveSchema = z.object({
  section_id: z.string().regex(UUID_PATTERN),
  date: z.string().refine((v) => isoDate(v) !== undefined),
  records: z
    .array(z.object({ enrollment_id: z.string().regex(UUID_PATTERN), status: z.enum(["P", "A", "L", "LV", "HD"]) }))
    .min(1)
    .max(1000),
});
