// Idempotency keys for counter collection. One key per (student, amount, method) until a payment succeeds:
// double taps, retries and dropped connections resend the same key, so the API records one payment.

export type Attempts = Map<string, string>;

/** UUID v4. getRandomValues also works on plain http (crypto.randomUUID does not). */
export function newKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * The key for this collection. Going back to an amount or method already tried gets its old key again
 * (that try may have been saved without us hearing). Call `attempts.clear()` after a success.
 */
export function attemptKey(attempts: Attempts, studentId: string, amountMinor: number, method: string): string {
  const what = `${studentId}|${amountMinor}|${method}`;
  const key = attempts.get(what) ?? newKey();
  attempts.set(what, key);
  return key;
}
