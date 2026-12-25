// The plan's student limit is a warning only, never a block (RULES R11.1).
import type { components } from "@fss/api-client";

export type PlanUsage = components["schemas"]["PlanUsage"] & Partial<Pick<components["schemas"]["ImportPlanUsage"], "after_import" | "will_exceed">>;

/** What to say: the limit is reached now, this import would pass it, or nothing. */
export function planWarning(usage: PlanUsage | null | undefined): "reached" | "willExceed" | null {
  if (!usage || usage.cap === null) return null;
  if (usage.reached) return "reached";
  return usage.will_exceed ? "willExceed" : null;
}
