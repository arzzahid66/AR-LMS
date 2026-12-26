import { describe, expect, it } from "vitest";
import { BATCH_RETRIES, runBatches, type BatchAnswer, type BatchGuardian, type BatchResult } from "./batch";

const people = (n: number): BatchGuardian[] => Array.from({ length: n }, (_, i) => ({ guardian_id: `g${i}`, seen_valid_until: null }));
const ok = (batch: BatchGuardian[]): BatchAnswer => ({ kind: "ok", results: batch.map((g) => ({ guardian_id: g.guardian_id, outcome: "issued" })) });

async function run(n: number, answers: (BatchAnswer | "ok" | "throw")[]) {
  const sent: number[] = [];
  const waits: number[] = [];
  const got: BatchResult[] = [];
  const outcome = await runBatches(
    people(n),
    async (batch) => {
      sent.push(batch.length);
      const next = answers.shift() ?? "ok";
      if (next === "throw") throw new Error("offline");
      return next === "ok" ? ok(batch) : next;
    },
    { onResults: (r) => got.push(...r), sleep: async (ms) => void waits.push(ms) },
  );
  return { sent, waits, got, outcome };
}

describe("parent logins in batches", () => {
  it("sends at most 10 at a time, one after another", async () => {
    const r = await run(23, []);
    expect(r.sent).toEqual([10, 10, 3]);
    expect(r.got).toHaveLength(23);
    expect(r.outcome).toEqual({ lost: [], notSent: [] });
  });

  it("waits and sends the same request again when the API is busy", async () => {
    const r = await run(12, [{ kind: "wait", seconds: 5 }, "ok", { kind: "wait", seconds: 5 }]);
    expect(r.sent).toEqual([10, 10, 2, 2]);
    expect(r.waits).toEqual([5000, 5000]);
    expect(r.got).toHaveLength(12);
  });

  it("gives up after a few waits, leaving the rest unsent", async () => {
    const busy: BatchAnswer = { kind: "wait", seconds: 5 };
    const r = await run(15, ["ok", ...Array<BatchAnswer>(BATCH_RETRIES + 1).fill(busy)]);
    expect(r.sent).toEqual([10, ...Array<number>(BATCH_RETRIES + 1).fill(5)]);
    expect(r.outcome.stopped).toEqual({ kind: "busy" });
    expect(r.outcome.notSent).toEqual(["g10", "g11", "g12", "g13", "g14"]);
  });

  it("keeps finished rows when the connection drops, and names the unanswered ones", async () => {
    const r = await run(25, ["ok", "throw"]);
    expect(r.got).toHaveLength(10);
    expect(r.sent).toEqual([10, 10]);
    expect(r.outcome.lost).toHaveLength(10);
    expect(r.outcome.notSent).toHaveLength(5);
  });

  it("stops on a refusal", async () => {
    const r = await run(11, [{ kind: "stop", error: "no" }]);
    expect(r.sent).toEqual([10]);
    expect(r.outcome).toEqual({ lost: [], notSent: people(11).map((g) => g.guardian_id), stopped: { kind: "stop", error: "no" } });
  });
});
