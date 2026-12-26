// Making parent logins for a section: small requests one after another. Pure; no Next.js imports.
import type { components } from "@fss/api-client";

export type BatchGuardian = components["schemas"]["BatchGuardian"];
export type BatchResult = components["schemas"]["BatchResult"];

/** The API's cap per request. */
export const BATCH_SIZE = 10;
/** How often one request is sent again after "busy, try later". */
export const BATCH_RETRIES = 5; // a school has one turn at a time: another office user's run makes "busy" normal

export type BatchAnswer =
  | { kind: "ok"; results: BatchResult[] }
  /** Nothing was written; send the same request again after `seconds`. */
  | { kind: "wait"; seconds: number }
  /** Nothing was written and trying again will not help now. */
  | { kind: "stop"; error: string }
  /** No answer: it may or may not have been done. */
  | { kind: "lost" };

export type BatchOutcome = {
  /** Sent, but never answered. */
  lost: string[];
  /** Never written: not sent, or refused. */
  notSent: string[];
  /** Why it stopped early: the API's refusal, "busy" after all retries, or no answer. */
  stopped?: { kind: "stop"; error: string } | { kind: "busy" } | { kind: "lost" };
};

export async function runBatches(
  guardians: BatchGuardian[],
  send: (batch: BatchGuardian[]) => Promise<BatchAnswer>,
  { onResults, sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)) }: { onResults: (results: BatchResult[]) => void; sleep?: (ms: number) => Promise<void> },
): Promise<BatchOutcome> {
  const ids = (list: BatchGuardian[]) => list.map((g) => g.guardian_id);
  for (let at = 0; at < guardians.length; at += BATCH_SIZE) {
    const batch = guardians.slice(at, at + BATCH_SIZE);
    let answer: BatchAnswer;
    for (let tried = 0; ; tried++) {
      try {
        answer = await send(batch);
      } catch {
        answer = { kind: "lost" };
      }
      if (answer.kind !== "wait" || tried >= BATCH_RETRIES) break;
      await sleep(Math.min(Math.max(answer.seconds, 1), 30) * 1000);
    }
    if (answer.kind === "ok") onResults(answer.results);
    else if (answer.kind === "lost") return { lost: ids(batch), notSent: ids(guardians.slice(at + BATCH_SIZE)), stopped: { kind: "lost" } };
    else return { lost: [], notSent: ids(guardians.slice(at)), stopped: answer.kind === "stop" ? answer : { kind: "busy" } };
  }
  return { lost: [], notSent: [] };
}
