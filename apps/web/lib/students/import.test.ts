import { describe, expect, it } from "vitest";
import { en } from "@/messages/en";
import {
  MAX_FILE_BYTES,
  PAGE_SIZE,
  afterSave,
  busyReason,
  readLimited,
  changedRows,
  compactReport,
  fileProblem,
  importPlan,
  matchesFilter,
  openSessions,
  pageOf,
  reasonKey,
  refusal,
  stillAsked,
  toDecisions,
  uploadError,
  withChoice,
  type Row,
} from "./import";

const row = (n: number, over: Partial<Row> = {}): Row => ({
  n,
  status: "ready",
  name: `S${n}`,
  klass: "Grade 1 - A",
  dob: "",
  guardian: "G",
  phone: "",
  issues: [],
  matches: [],
  decision: null,
  family: { kind: "new", family_no: null, with_rows: [], suggestion: null, join: false },
  ...over,
});
const dup = (n: number, over: Partial<Row> = {}) => row(n, { status: "duplicate", matches: [{ visible: false, reason: "name_dob" }], ...over });

describe("file checks before sending", () => {
  it("refuses over 2 MB, Excel and empty files", () => {
    expect(fileProblem({ name: "a.csv", size: MAX_FILE_BYTES })).toBeNull();
    expect(fileProblem({ name: "a.csv", size: MAX_FILE_BYTES + 1 })).toBe("imp.up.tooLarge");
    expect(fileProblem({ name: "a.XLSX", size: 10 })).toBe("imp.up.excel");
    expect(fileProblem({ name: "a.csv", size: 0 })).toBe("imp.up.empty");
  });

  it("turns the API's refusals into our own strings", () => {
    expect(uploadError(409).key).toBe("imp.up.alreadyImported");
    expect(uploadError(422, "wrong column headers: use the template; missing: phone, cnic")).toEqual({ key: "imp.up.missing", vars: { columns: "phone, cnic" } });
    expect(uploadError(422, "row 7: the file cannot be read (broken quotes)")).toEqual({ key: "imp.up.broken", vars: { row: "7" } });
    expect(uploadError(422, "this is an Excel file: save it as 'CSV UTF-8' and upload that").key).toBe("imp.up.excel");
    expect(uploadError(422, "something new").key).toBe("imp.up.failed");
    expect(uploadError(422, "row 4: the address cell is longer than 500 characters")).toEqual({ key: "imp.up.longCell", vars: { row: "4", column: "address" } });
    expect(uploadError(422, "this session has ended: choose the current or a coming session").key).toBe("imp.up.sessionEnded");
    expect(uploadError(429, "too many uploads: at most 20 in an hour, try again later").key).toBe("imp.up.tooManyHour");
    expect(uploadError(429, "too many uploads: at most 60 in a day, try again later").key).toBe("imp.up.tooManyDay");
    expect(uploadError(413, "the upload is too large: a file can be 2 MB at most").key).toBe("imp.up.tooLarge");
  });

  it("offers only the current year and years that have not ended", () => {
    const years = [
      { id: "old", is_current: false, ends_on: "2026-03-31" },
      { id: "late", is_current: true, ends_on: "2026-03-31" },
      { id: "today", is_current: false, ends_on: "2026-12-25" },
      { id: "next", is_current: false, ends_on: "2028-03-31" },
    ];
    expect(openSessions(years, "2026-12-25").map((s) => s.id)).toEqual(["late", "today", "next"]);
  });
});

describe("the API's queue", () => {
  it("tells a full queue from the upload limit and from a server that is down", () => {
    expect(busyReason(429, "too many import requests at once: wait for the others to finish")).toBe("tooMany");
    expect(busyReason(503, "the import is busy: try again in a moment")).toBe("busy");
    expect(busyReason(429, "too many uploads: at most 20 in an hour, try again later")).toBeNull();
    expect(busyReason(503, "")).toBeNull();
    expect(uploadError(429, "too many import requests at once: wait for the others to finish").key).toBe("imp.busy.tooMany");
    expect(uploadError(503, "the import is busy: try again in a moment").key).toBe("imp.busy.busy");
    expect(uploadError(413, "Content Too Large").key).toBe("imp.up.tooLarge");
  });
});

describe("reading an upload", () => {
  const stream = (chunks: string[], end = true) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
        if (end) c.close();
      },
    });

  it("joins the bytes, stops at the limit and gives up on a slow sender", async () => {
    expect(await readLimited(stream(["ab", "cd"]), 4, 1000)).toEqual(new TextEncoder().encode("abcd"));
    expect(await readLimited(stream(["ab", "cde"], false), 4, 1000)).toBe("tooLarge");
    expect(await readLimited(stream(["ab"], false), 4, 20)).toBe("slow");
    expect(await readLimited(null, 4, 20)).toHaveLength(0);
  });
});

describe("reasons", () => {
  it("has a translation for every code of the check", () => {
    const issues: [string, string][] = [
      ["date", "date_of_birth"], ["too_long", "family_no"], ["invalid", "first_name"], ["example", "first_name"], ["extra_cells", "address"],
      ["required", "first_name"], ["required", "relation"], ["required", "guardian_name"], ["required", "class"], ["required", "section"],
      ["choice", "gender"], ["choice", "relation"], ["roll_no", "roll_no"], ["phone", "phone"], ["cnic", "cnic"], ["needs_section", "roll_no"],
      ["unknown_class", "class"], ["unknown_section", "section"], ["taken", "admission_no"], ["twice", "admission_no"], ["section_full", "section"],
      ["roll_taken", "roll_no"], ["family_hidden", "cnic"], ["family_conflict", "cnic"], ["family_conflict", "family_no"],
      ["family_too_big", "cnic"], ["family_too_big", "family_no"], ["too_many_guardians", "guardian_name"], ["cnic_name", "cnic"],
    ];
    for (const [code, column] of issues) {
      const key = reasonKey({ code, column });
      expect(key && en[key], `${code}:${column}`).toBeTruthy();
    }
    expect(reasonKey({ code: "brand_new", column: "phone" })).toBeNull();
  });
});

describe("decisions", () => {
  it("keeps what was not confirmed, including a change made while saving", () => {
    let pending = withChoice({}, 2, { duplicate: "skip" });
    pending = withChoice(pending, 3, { join_family: true });
    const sent = pending;
    pending = withChoice(pending, 2, { duplicate: "new" });
    pending = withChoice(pending, 4, { duplicate: "skip" });
    expect(afterSave(pending, sent)).toEqual({ 2: { duplicate: "new" }, 4: { duplicate: "skip" } });
    expect(toDecisions({ 3: { join_family: false } })).toEqual([{ row_no: 3, join_family: false }]);
  });

  it("drops only the choices a row no longer asks for", () => {
    const rows = [dup(2), row(3)];
    expect(stillAsked({ 2: { duplicate: "skip" }, 3: { duplicate: "new", join_family: true } }, rows)).toEqual({ 2: { duplicate: "skip" } });
  });
});

describe("the list", () => {
  const rows = [row(2), row(3, { status: "error" }), dup(4), dup(5, { decision: "skip" })];

  it("filters", () => {
    const of = (f: Parameters<typeof matchesFilter>[1]) => rows.filter((r) => matchesFilter(r, f)).map((r) => r.n);
    expect(of("errors")).toEqual([3]);
    expect(of("duplicates")).toEqual([4, 5]);
    expect(of("undecided")).toEqual([4]);
    expect(of("ready")).toEqual([2]);
  });

  it("shows a page of 2,000 rows, never past the end", () => {
    const many = Array.from({ length: 2000 }, (_, i) => i);
    expect(pageOf(many, 1).items).toHaveLength(PAGE_SIZE);
    expect(pageOf(many, 999)).toMatchObject({ page: 80, pages: 80 });
    expect(pageOf([], 3)).toMatchObject({ page: 1, pages: 1, items: [] });
  });
});

describe("before and after the import", () => {
  it("counts students and families, not skipped or wrong rows", () => {
    const fam = (with_rows: number[], kind: "new" | "existing" = "new") => ({ kind, family_no: null, with_rows, suggestion: null, join: false });
    const rows = [
      row(2, { family: fam([3]) }),
      row(3, { family: fam([2]), klass: "" }),
      dup(4, { decision: "new", family: fam([]) }),
      dup(5, { decision: "skip", family: { kind: "none" } as Row["family"] }),
      row(6, { family: fam([], "existing") }),
      row(7, { status: "error" }),
    ];
    expect(importPlan(rows)).toEqual({ students: 4, newFamilies: 2, existingFamilies: 1, inClasses: 3 });
  });

  it("says which rows changed, and why a run was refused", () => {
    const after = [row(2), row(3, { status: "error", issues: [{ column: "admission_no", code: "taken", message: "", value: "1" }] })];
    expect(changedRows([row(2), row(3)], after)).toEqual([3]);
    expect(refusal("decide every possible duplicate first")).toBe("undecided");
    expect(refusal("this import is already discarded")).toBe("closed");
    expect(refusal("this session has ended: choose the current or a coming session")).toBe("ended");
    expect(refusal("row 9 is not in this file")).toBe("unknownRow");
    expect(refusal("the data changed since the check: nothing was imported, check the rows again")).toBe("changed");
  });

  it("keeps only what the screen needs from a report", () => {
    const report = compactReport({
      id: "i", status: "checked", branch_id: "b", session_id: "s", row_count: 1, created_at: "", expires_at: null, imported_at: null, summary: null, token: "t", totals: null, other_branch_matches_limited: true,
      rows: [{ row_no: 2, status: "error", values: { first_name: "A", last_name: "B", class: "Grade 1", section: "A", address: "x", phone: "12" }, issues: [{ column: "phone", code: "phone", message: "m" }], matches: [], decision: null, family: { kind: "none", family_no: null, with_rows: [], suggestion: null, join: false } }],
    });
    expect(report.rows[0]).toMatchObject({ n: 2, name: "A B", klass: "Grade 1 - A", issues: [{ value: "12" }] });
    expect(report.rows[0]).not.toHaveProperty("values");
    expect(report.hiddenLimited).toBe(true);
  });
});
