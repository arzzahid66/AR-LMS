// The fee check of one school for the Super Admin (counts only). Pure: no Next.js imports.
import type { platformComponents } from "@fss/api-client";

type Summary = platformComponents["schemas"]["FeeCheckSummary"];

/** "ok" only for a finished, clean, recent check. `problems` is from the last finished check. */
export function feeCheckStatus(check: Summary | null) {
  if (!check) return { state: "off", problems: 0 } as const;
  const { status, stale, mismatch_count: problems } = check;
  const state = status === "ok" && stale ? "stale" : status;
  return { state, problems } as const;
}
