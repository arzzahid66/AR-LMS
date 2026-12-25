import { formatCount } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { planWarning, type PlanUsage } from "@/lib/students/plan";

/** A calm note, not an alert: nothing is refused. Renders nothing when there is nothing to say. */
export function PlanNotice({ usage }: { usage: PlanUsage | null | undefined }) {
  const t = getT();
  const warning = planWarning(usage);
  if (!warning || !usage) return null;
  const vars = { cap: formatCount(usage.cap!), count: formatCount(usage.active_students), after: formatCount(usage.after_import ?? 0) };
  return (
    <p data-testid="plan-notice" className="rounded-md border bg-muted px-3 py-2 text-sm">
      {t(warning === "reached" ? "plan.reached" : "plan.willExceed", vars)}
    </p>
  );
}
