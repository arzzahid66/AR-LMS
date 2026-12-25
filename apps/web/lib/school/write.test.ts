import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { WRITE_TIMEOUT_MS, isImportRunning, writeProblemKey } from "./write";

describe("writes while a student import runs", () => {
  it("knows the API's refusal from a server that does not answer", () => {
    expect(isImportRunning(503, "an import is running, try again in a moment")).toBe(true);
    expect(isImportRunning(503, "")).toBe(false);
    expect(isImportRunning(503, "the import is busy: try again in a moment")).toBe(false);
    expect(isImportRunning(409, "an import is running, try again in a moment")).toBe(false);
  });

  it("says nothing was saved only when the API said so", () => {
    const t = getT("en");
    expect(t(writeProblemKey({ importing: true }))).toContain("Nothing was saved");
    expect(t(writeProblemKey({}))).toContain("may or may not have been saved");
    expect(writeProblemKey({}, "rc.err.noAnswer")).toBe("rc.err.noAnswer");
    expect(writeProblemKey({ importing: true }, "rc.err.noAnswer")).toBe("sch.err.importRunning");
  });

  it("waits longer for a write than for a read", () => {
    expect(WRITE_TIMEOUT_MS).toBeGreaterThanOrEqual(20_000);
  });
});
