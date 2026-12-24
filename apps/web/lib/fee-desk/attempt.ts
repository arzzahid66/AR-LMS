// The unanswered counter collection (API mode). It is kept in sessionStorage from the moment Save is pressed
// until the API settles it, so it survives a reload or signing in again. Checking it resends the same key and
// body, so the API records at most one payment. One per student and owner (school + user). No names or phones.

export type Attempt = {
  student_id: string;
  amount_minor: number;
  method: "cash" | "bank";
  reference: string | null;
  idempotency_key: string;
  /** When Save was first pressed (ISO). Missing on attempts stored before this was recorded. */
  made_at?: string;
};

/** UUID v4. getRandomValues also works on plain http (crypto.randomUUID does not). */
export function newKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const PREFIX = "fss.fee.attempt:";
const slot = (owner: string, studentId: string) => `${PREFIX}${owner}:${studentId}`;
const memory = new Map<string, string>(); // used when the browser refuses storage
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export function subscribeAttempts(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The stored text (a stable snapshot for React), or null. */
export function readAttempt(owner: string, studentId: string): string | null {
  const key = slot(owner, studentId);
  try {
    return sessionStorage.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

export function parseAttempt(raw: string | null, studentId: string): Attempt | null {
  if (!raw) return null;
  try {
    const a = JSON.parse(raw) as Partial<Attempt> | null;
    const ok =
      a?.student_id === studentId &&
      Number.isInteger(a.amount_minor) &&
      a.amount_minor! > 0 &&
      (a.method === "cash" || a.method === "bank") &&
      (a.reference === null || typeof a.reference === "string") &&
      typeof a.idempotency_key === "string";
    if (!ok) return null;
    // A time that can't be read is shown as not recorded; the attempt itself is kept.
    if (typeof a.made_at !== "string" || Number.isNaN(Date.parse(a.made_at))) delete a.made_at;
    return a as Attempt;
  } catch {
    return null;
  }
}

export function keepAttempt(owner: string, attempt: Attempt) {
  const key = slot(owner, attempt.student_id);
  const raw = JSON.stringify(attempt);
  try {
    sessionStorage.setItem(key, raw);
  } catch {
    memory.set(key, raw);
  }
  changed();
}

/** Removes it only if it is still the attempt with this request key: a late answer must not drop a newer one. */
export function clearAttempt(owner: string, studentId: string, requestKey: string) {
  if (parseAttempt(readAttempt(owner, studentId), studentId)?.idempotency_key !== requestKey) return;
  const key = slot(owner, studentId);
  memory.delete(key);
  try {
    sessionStorage.removeItem(key);
  } catch {
    // storage refused: it was only in memory
  }
  changed();
}

/** Is any of this user's attempts still unanswered in this tab? */
export function hasAttempt(owner: string): boolean {
  const prefix = slot(owner, "");
  let keys = [...memory.keys()];
  try {
    keys = keys.concat(Object.keys(sessionStorage));
  } catch {
    // storage refused: only memory to look at
  }
  return keys.some((k) => k.startsWith(prefix));
}

/** Sign-out: nothing stays in the tab for the next person. */
export function clearAllAttempts() {
  memory.clear();
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(PREFIX)) sessionStorage.removeItem(key);
  } catch {
    // storage refused: nothing was kept there
  }
  changed();
}
