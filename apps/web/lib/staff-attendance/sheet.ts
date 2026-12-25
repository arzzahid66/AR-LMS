// Pure logic for the staff attendance sheet. Unlike the student sheet, nothing is preselected: a staff
// member without a status is "not marked" until the office taps one (or "All present").
import { z } from "zod";
import type { components } from "@fss/api-client";
import { attendanceErrorKey } from "@/lib/roll-call/errors";
import { UUID_PATTERN } from "@/lib/roll-call/patterns";
import { isoDate, type Status } from "@/lib/roll-call/sheet";
import type { MessageKey } from "@/messages/en";

export type StaffRow = components["schemas"]["StaffRow"];

/** What the office typed for one person. `base` is the record's version when the typing started. */
export type Edit = { status: Status | null; check_in: string; check_out: string; note: string; base: number | null };
export type Edits = Record<string, Edit>;

/** "08:00:00" -> "08:00"; null -> "". */
export const hhmm = (time: string | null | undefined) => time?.slice(0, 5) ?? "";
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export const savedEdit = (row: StaffRow): Edit => ({
  status: row.status,
  check_in: hhmm(row.check_in),
  check_out: hhmm(row.check_out),
  note: row.note ?? "",
  base: row.version,
});

export const valueFor = (row: StaffRow, edits: Edits): Edit => edits[row.staff_id] ?? savedEdit(row);

/** An absent or on-leave person has no check-in or check-out. */
export const hasTimes = (status: Status | null) => status !== "A" && status !== "LV";

/** What would be written: the typed values, without times for A and LV. */
function written(v: Edit) {
  const times = hasTimes(v.status);
  return { status: v.status, check_in: times ? v.check_in : "", check_out: times ? v.check_out : "", note: v.note.trim() };
}

export function isDirty(row: StaffRow, edits: Edits): boolean {
  if (!edits[row.staff_id]) return false;
  const a = written(edits[row.staff_id]);
  const b = written(savedEdit(row));
  return a.status !== b.status || a.check_in !== b.check_in || a.check_out !== b.check_out || a.note !== b.note;
}

/** Someone else saved this person after the office started typing: it must choose before saving. */
export const isConflict = (row: StaffRow, edits: Edits) => isDirty(row, edits) && edits[row.staff_id].base !== row.version;

export function change(row: StaffRow, edits: Edits, patch: Partial<Edit>): Edits {
  return { ...edits, [row.staff_id]: { ...valueFor(row, edits), ...patch } };
}

/** "All present": everyone who has no status yet. Exceptions already chosen or saved stay. */
export function allPresent(rows: StaffRow[], edits: Edits): Edits {
  return rows.reduce((out, row) => (valueFor(row, out).status ? out : change(row, out, { status: "P" })), edits);
}

/** Minutes after the shift start, to suggest "Late" to someone not yet marked so. The office decides. */
export function suggestedLate(row: StaffRow, v: Edit): number | null {
  if ((v.status !== null && v.status !== "P") || !v.check_in || !row.shift_start) return null;
  const late = minutes(v.check_in) - minutes(hhmm(row.shift_start));
  return late > 0 ? late : null;
}

export type Problem = "status" | "order";

export function problem(v: Edit): Problem | null {
  if (!v.status) return "status";
  if (hasTimes(v.status) && v.check_in && v.check_out && v.check_out < v.check_in) return "order";
  return null;
}

/** The changed people, as the API wants them. */
export function records(rows: StaffRow[], edits: Edits) {
  return rows
    .filter((row) => isDirty(row, edits))
    .map((row) => {
      const v = written(edits[row.staff_id]);
      return {
        staff_id: row.staff_id,
        status: v.status as Status,
        check_in: v.check_in || null,
        check_out: v.check_out || null,
        note: v.note || null,
        version: edits[row.staff_id].base,
      };
    });
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable();

/** The same rules as the API (`StaffSheetSave`). */
export const saveSchema = z.object({
  branch_id: z.string().regex(UUID_PATTERN),
  date: z.string().refine((v) => isoDate(v) !== undefined),
  reason: z.string().max(500).nullable(),
  records: z
    .array(
      z
        .object({
          staff_id: z.string().regex(UUID_PATTERN),
          status: z.enum(["P", "A", "L", "LV", "HD"]),
          check_in: time,
          check_out: time,
          note: z.string().max(500).nullable(),
          version: z.number().int().nullable(),
        })
        .refine((r) => hasTimes(r.status) || (!r.check_in && !r.check_out))
        .refine((r) => !r.check_in || !r.check_out || r.check_out >= r.check_in),
    )
    .min(1)
    .max(1000),
});

const KNOWN: Record<string, MessageKey> = {
  "someone else changed these records; reload the sheet": "sta.err.stale",
  "a staff member is not on this sheet": "sta.err.listChanged",
  "a staff member appears twice": "sta.err.listChanged",
  "give a reason to change a past day": "sta.err.reason",
  "date is before the current session": "sta.err.beforeSession",
};

export const staffErrorKey = (detail: string): MessageKey | null => KNOWN[detail.trim().toLowerCase()] ?? attendanceErrorKey(detail);
