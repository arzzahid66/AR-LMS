// What the school screens may say about the nightly fee check. Pure: no Next.js imports.
// "ok" is only for a finished, clean, recent check: never for never checked, failed or stale.
import type { components } from "@fss/api-client";
import type { SResult } from "@/lib/school/api";

export type FeeCheck = components["schemas"]["FeeCheck"];

export type FeeCheckView =
  | { kind: "hidden" } // not a whole-school fee viewer, or fees are off: show nothing
  | { kind: "unreadable" }
  | {
      kind: "checked";
      state: "never" | "failed" | "mismatch" | "stale" | "ok";
      banner: "mismatch" | "failed" | "stale" | null; // a failed latest run always shows one
      /** When the last finished check ran; null = none has finished. */
      checkedAt: string | null;
      /** Problems found by that check. */
      count: number;
    };

export function feeCheckView(result: SResult<FeeCheck>): FeeCheckView {
  if (result.kind === "forbidden" || result.kind === "not_found") return { kind: "hidden" };
  if (result.kind !== "ok") return { kind: "unreadable" };
  const { latest, last_completed: done, stale } = result.data;
  const mismatch = done?.status === "mismatch";
  const failed = latest?.status === "failed";
  return {
    kind: "checked",
    state: failed ? "failed" : !done ? "never" : mismatch ? "mismatch" : stale ? "stale" : "ok",
    banner: mismatch ? "mismatch" : failed ? "failed" : stale || !done ? "stale" : null,
    checkedAt: done?.finished_at ?? null,
    count: done?.mismatch_count ?? 0,
  };
}

// Kinds that have their own wording. A newer API may send others: they get a general sentence.
const KINDS = [
  "challan_total",
  "over_paid",
  "negative_paid",
  "void_paid",
  "discount_line",
  "previous_balance",
  "payment_allocations",
  "allocation_student",
  "allocation_sign",
  "reversal_mirror",
  "reversal_allocations",
  "reversed_twice",
  "receipt_count",
  "challan_count",
  "orphan_allocation",
  "orphan_line",
] as const satisfies readonly FeeCheck["findings"][number]["kind"][];

/** Kinds whose expected / found are counts, not paisa. */
export const COUNT_KINDS: readonly string[] = ["reversed_twice", "receipt_count", "challan_count"];

export const isKnownKind = (kind: string): kind is (typeof KINDS)[number] => (KINDS as readonly string[]).includes(kind);
