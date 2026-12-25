// Student CSV import: the pure rules of the screens. No "use client" and no Next.js imports, so the
// actions, the routes, the components and the tests share them.
import type { components } from "@fss/api-client";
import type { MessageKey } from "@/messages/en";

type S = components["schemas"];

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const PAGE_SIZE = 25;

/** An import request may wait 30 s in the API's queue before its work starts: leave room for both. */
export const CALL_MS = 90_000;
export const RUN_MS = 150_000;
/** How long our upload route waits for the file from the browser. */
export const READ_MS = 30_000;

/** The API's queue turned the request away: nothing was done, so trying again is safe. */
export type Busy = "busy" | "tooMany";

export function busyReason(status: number, detail: string): Busy | null {
  if (status === 429 && detail.startsWith("too many import requests")) return "tooMany";
  if (status === 503 && detail.startsWith("the import is busy")) return "busy";
  return null;
}

/** The body, "tooLarge" as soon as it passes the limit, or "slow" when it has not all arrived in time. */
export async function readLimited(body: ReadableStream<Uint8Array> | null, limit: number, ms: number): Promise<Uint8Array | "tooLarge" | "slow"> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  let slow = false;
  const timer = setTimeout(() => {
    slow = true;
    void reader.cancel(); // ends the pending read
  }, ms);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (slow) return "slow";
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel();
        return "tooLarge";
      }
      chunks.push(value);
    }
  } finally {
    clearTimeout(timer);
  }
  const file = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    file.set(chunk, at);
    at += chunk.byteLength;
  }
  return file;
}

/** What one row card needs: the whole report of 2,000 rows would be heavy on a phone. */
export type Row = {
  n: number;
  status: S["ImportRow"]["status"];
  name: string;
  klass: string;
  dob: string;
  guardian: string;
  phone: string;
  issues: (S["Issue"] & { value: string })[];
  matches: S["Match"][];
  decision: S["ImportRow"]["decision"];
  family: S["FamilyPlan"];
};

export type Report = {
  id: string;
  status: S["ImportReport"]["status"];
  expiresAt: string | null;
  token: string | null;
  totals: S["Totals"] | null;
  summary: S["Summary"] | null;
  /** Some possible matches in branches the user may not see were left out (very common names). */
  hiddenLimited: boolean;
  /** The plan limit, while the file is open. */
  plan: S["ImportPlanUsage"] | null;
  rows: Row[];
};

export function compactReport(r: S["ImportReport"]): Report {
  return {
    id: r.id,
    status: r.status,
    expiresAt: r.expires_at,
    token: r.token,
    totals: r.totals,
    summary: r.summary,
    hiddenLimited: r.other_branch_matches_limited,
    plan: r.plan ?? null,
    rows: r.rows.map((row) => {
      const v = (column: string) => row.values[column] ?? "";
      return {
        n: row.row_no,
        status: row.status,
        name: [v("first_name"), v("last_name")].filter(Boolean).join(" "),
        klass: [v("class"), v("section")].filter(Boolean).join(" - "),
        dob: v("date_of_birth"),
        guardian: v("guardian_name"),
        phone: v("phone"),
        issues: row.issues.map((i) => ({ ...i, value: v(i.column) })),
        matches: row.matches,
        decision: row.decision,
        family: row.family,
      };
    }),
  };
}

// ---- filters and pages ------------------------------------------------------------------------

export const FILTERS = ["all", "errors", "duplicates", "undecided", "ready"] as const;
export type Filter = (typeof FILTERS)[number];

export function matchesFilter(row: Row, filter: Filter): boolean {
  if (filter === "all") return true;
  if (filter === "errors") return row.status === "error";
  if (filter === "ready") return row.status === "ready";
  if (filter === "undecided") return row.status === "duplicate" && row.decision === null;
  return row.status === "duplicate";
}

export function pageOf<T>(items: readonly T[], page: number, size = PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, page), pages);
  return { pages, page: current, items: items.slice((current - 1) * size, current * size) };
}

// ---- reasons ----------------------------------------------------------------------------------

const REASONS: Record<string, MessageKey> = {
  date: "imp.why.date",
  too_long: "imp.why.tooLong",
  invalid: "imp.why.invalid",
  example: "imp.why.example",
  extra_cells: "imp.why.extraCells",
  roll_no: "imp.why.rollNo",
  phone: "imp.why.phone",
  cnic: "imp.why.cnic",
  needs_section: "imp.why.needsSection",
  unknown_class: "imp.why.unknownClass",
  unknown_section: "imp.why.unknownSection",
  taken: "imp.why.taken",
  twice: "imp.why.twice",
  section_full: "imp.why.sectionFull",
  roll_taken: "imp.why.rollTaken",
  family_hidden: "imp.why.familyHidden",
  family_too_big: "imp.why.familyTooBig",
  too_many_guardians: "imp.why.tooManyGuardians",
  cnic_name: "imp.why.cnicName",
  "choice:gender": "imp.why.gender",
  "choice:relation": "imp.why.relation",
  "required:first_name": "imp.why.required",
  "required:relation": "imp.why.relationNeeded",
  "required:guardian_name": "imp.why.guardianNeeded",
  "required:class": "imp.why.classAndSection",
  "required:section": "imp.why.classAndSection",
  "family_conflict:cnic": "imp.why.familyCnic",
  "family_conflict:family_no": "imp.why.familyNo",
};

/** The API's code (with the column where one code has two meanings); null = show the API's words. */
export function reasonKey(issue: { code: string; column: string }): MessageKey | null {
  return REASONS[`${issue.code}:${issue.column}`] ?? REASONS[issue.code] ?? null;
}

// ---- decisions --------------------------------------------------------------------------------

export type Choice = { duplicate?: "skip" | "new"; join_family?: boolean };
/** Choices made on screen and not yet confirmed by the server, by row number. */
export type Pending = Record<number, Choice>;

export const toDecisions = (pending: Pending): S["RowDecision"][] => Object.entries(pending).map(([n, choice]) => ({ row_no: Number(n), ...choice }));

export function withChoice(pending: Pending, n: number, choice: Choice): Pending {
  return { ...pending, [n]: { ...pending[n], ...choice } };
}

/** After a save: what was sent is done, unless it was changed again meanwhile. */
export function afterSave(pending: Pending, sent: Pending): Pending {
  const left: Pending = {};
  for (const [key, choice] of Object.entries(pending)) {
    const done = sent[Number(key)];
    const rest: Choice = {};
    if (choice.duplicate !== undefined && choice.duplicate !== done?.duplicate) rest.duplicate = choice.duplicate;
    if (choice.join_family !== undefined && choice.join_family !== done?.join_family) rest.join_family = choice.join_family;
    if (Object.keys(rest).length > 0) left[Number(key)] = rest;
  }
  return left;
}

/** Drop choices the rows no longer ask for (the school changed): the API refuses the whole save for one. */
export function stillAsked(pending: Pending, rows: readonly Row[]): Pending {
  const byNo = new Map(rows.map((r) => [r.n, r]));
  const left: Pending = {};
  for (const [key, choice] of Object.entries(pending)) {
    const row = byNo.get(Number(key));
    const kept: Choice = {};
    if (choice.duplicate !== undefined && row && row.matches.length > 0) kept.duplicate = choice.duplicate;
    if (choice.join_family !== undefined && row?.family.suggestion) kept.join_family = choice.join_family;
    if (Object.keys(kept).length > 0) left[Number(key)] = kept;
  }
  return left;
}

// ---- import -----------------------------------------------------------------------------------

/** What pressing "Import" will do, for the confirmation. */
export function importPlan(rows: readonly Row[]) {
  const chosen = rows.filter((r) => r.status === "ready" || (r.status === "duplicate" && r.decision === "new"));
  const families = (kind: "new" | "existing") =>
    new Set(chosen.filter((r) => r.family.kind === kind).map((r) => Math.min(r.n, ...(r.family.with_rows ?? [])))).size;
  return { students: chosen.length, newFamilies: families("new"), existingFamilies: families("existing"), inClasses: chosen.filter((r) => r.klass !== "").length };
}

/** Rows that differ between two checks of the same file, to say what changed after a refusal. */
export function changedRows(before: readonly Row[], after: readonly Row[]): number[] {
  const shown = (r: Row) => JSON.stringify([r.status, r.decision, r.issues.map((i) => [i.column, i.code]), r.matches, r.family]);
  const old = new Map(before.map((r) => [r.n, shown(r)]));
  return after.filter((r) => old.get(r.n) !== shown(r)).map((r) => r.n);
}

export type Refusal = "changed" | "undecided" | "nothing" | "fileDone" | "closed" | "ended" | "unknownRow";

export function refusal(detail: string): Refusal {
  if (detail.startsWith("decide every")) return "undecided";
  if (detail.startsWith("there is no row")) return "nothing";
  if (detail.startsWith("this file has already")) return "fileDone";
  if (detail.startsWith("this import is already")) return "closed";
  if (detail.startsWith("this session has ended")) return "ended";
  if (/^row \d+ is not in this file$/.test(detail)) return "unknownRow";
  return "changed";
}

// ---- upload -----------------------------------------------------------------------------------

export type UploadError = { key: MessageKey; vars?: Record<string, string> };

/** The API's plain-English file refusals, as translatable strings. */
export function uploadError(status: number, detail = ""): UploadError {
  if (status === 413) return { key: "imp.up.tooLarge" };
  if (status === 408) return { key: "imp.up.slow" };
  if (status === 409) return { key: "imp.up.alreadyImported" };
  const busy = busyReason(status, detail);
  if (busy) return { key: `imp.busy.${busy}` };
  if (status === 429) return { key: detail.includes("in a day") ? "imp.up.tooManyDay" : "imp.up.tooManyHour" };
  if (status === 401) return { key: "imp.up.signedOut" };
  if (status === 403 || status === 404) return { key: "imp.up.notAllowed" };
  if (status === 422) {
    if (detail.startsWith("this is an Excel file")) return { key: "imp.up.excel" };
    if (detail.startsWith("the file is not UTF-8")) return { key: "imp.up.utf8" };
    if (detail.startsWith("the file is not a text")) return { key: "imp.up.notText" };
    if (detail.startsWith("the file is empty")) return { key: "imp.up.empty" };
    if (detail.startsWith("the file has no student")) return { key: "imp.up.noRows" };
    if (detail.startsWith("the file has more than")) return { key: "imp.up.tooManyRows" };
    const missing = /^wrong column headers: use the template(?:; missing: (.+))?$/.exec(detail);
    if (missing) return missing[1] ? { key: "imp.up.missing", vars: { columns: missing[1] } } : { key: "imp.up.headers" };
    if (detail.startsWith("this session has ended")) return { key: "imp.up.sessionEnded" };
    const long = /^row (\d+): the (\w+) cell is longer than/.exec(detail);
    if (long) return { key: "imp.up.longCell", vars: { row: long[1], column: long[2] } };
    const broken = /^row (\d+): the file cannot be read/.exec(detail);
    if (broken) return { key: "imp.up.broken", vars: { row: broken[1] } };
  }
  return { key: "imp.up.failed" };
}

/** The years an upload may go into (the API's rule): the current one, or one that has not ended. */
export function openSessions<S extends { is_current: boolean; ends_on: string }>(sessions: readonly S[], today = karachiToday()): S[] {
  return sessions.filter((s) => s.is_current || s.ends_on >= today);
}

/** YYYY-MM-DD on the school's calendar. */
const karachiToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());

/** A file the browser can already refuse, before sending anything. */
export function fileProblem(file: { name: string; size: number }): MessageKey | null {
  if (/\.(xlsx?|ods)$/i.test(file.name)) return "imp.up.excel";
  if (file.size === 0) return "imp.up.empty";
  if (file.size > MAX_FILE_BYTES) return "imp.up.tooLarge";
  return null;
}
