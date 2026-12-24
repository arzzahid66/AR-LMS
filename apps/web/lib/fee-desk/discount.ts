// Student discounts: typed input checks and the preview of what saving will do. Whole paisa and integer
// math only. The API and database stay the real check; this only tells the person beforehand.
import { z } from "zod";

export type DiscountType = "percent" | "fixed" | "waiver";
export const DISCOUNT_TYPES: readonly DiscountType[] = ["percent", "fixed", "waiver"];

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/** Same rules as the API's DiscountCreate. */
export const discountSchema = z
  .object({
    student_id: z.uuid(),
    fee_head_id: z.uuid(),
    type: z.enum(["percent", "fixed", "waiver"]),
    value: z.int().positive().max(100_000_000_000).nullable(),
    first_period: month,
    last_period: month,
    reason: z.string().trim().min(1).max(500),
  })
  .refine((d) => (d.value === null) === (d.type === "waiver"), { path: ["value"] })
  .refine((d) => d.type !== "percent" || d.value === null || d.value <= 100, { path: ["value"] })
  .refine((d) => d.first_period <= d.last_period, { path: ["last_period"] });
export type DiscountInput = z.infer<typeof discountSchema>;

/** A whole percent 1 to 100 as typed, else null. */
export function readPercent(text: string): number | null {
  const clean = text.trim();
  const n = /^\d{1,3}$/.test(clean) ? Number(clean) : 0;
  return n >= 1 && n <= 100 ? n : null;
}

/** Paisa taken off a charge, as the API does it: percent rounds down, never more than the charge. */
export function amountOff(type: DiscountType, value: number | null, charge: number): number {
  if (value === null) return charge;
  if (type === "percent") return Number((BigInt(charge) * BigInt(value)) / BigInt(100));
  return Math.min(value, charge);
}

/**
 * Applies at once, or waits for approval (at or below the school's limit = at once; a waiver is 100%).
 * `charge` is the class fee: null = none set, undefined = we could not read it.
 * `ownAuto` false with a limit set = the caller set that limit, so their own request always waits ("own").
 */
export function discountOutcome(
  type: DiscountType,
  value: number | null,
  charge: number | null | undefined,
  limitPct: number,
  ownAuto = true,
): "now" | "approval" | "own" | "unknown" {
  const outcome = withinLimit(type, value, charge, limitPct);
  return !ownAuto && limitPct > 0 && outcome !== "approval" ? "own" : outcome;
}

function withinLimit(type: DiscountType, value: number | null, charge: number | null | undefined, limitPct: number): "now" | "approval" | "unknown" {
  if (type === "waiver") return limitPct >= 100 ? "now" : "approval";
  if (value === null) return "unknown";
  if (type === "percent") return value <= limitPct ? "now" : "approval";
  if (charge === undefined) return "unknown";
  if (charge === null) return "approval";
  return BigInt(value) * BigInt(100) <= BigInt(limitPct) * BigInt(charge) ? "now" : "approval";
}
