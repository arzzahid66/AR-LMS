// Writes to the school API: how long to wait, and what to say when there is no plain answer. Pure.
import type { MessageKey } from "@/messages/en";

/** Longer than the API can make a write wait, so the web does not give up on something that is then saved. */
export const WRITE_TIMEOUT_MS = 20_000;
export const writeSignal = () => AbortSignal.timeout(WRITE_TIMEOUT_MS);

/** The API refused the write because a student import holds what it needs: nothing was saved. */
export const isImportRunning = (status: number, detail: string) => status === 503 && detail.startsWith("an import is running");

/** For a write that ended as "unavailable": refused by a running import, or no answer (it may be saved). */
export function writeProblemKey(result: { importing?: boolean }, noAnswer: MessageKey = "sch.err.maybeSaved"): MessageKey {
  return result.importing ? "sch.err.importRunning" : noAnswer;
}
