import { getT } from "@/lib/i18n";
import { feeCheckStatus } from "@/lib/platform/fee-check";
import type { SchoolSummary } from "@/lib/platform/api";
import { cn } from "@/lib/utils";

// Platform console only (never school-facing), so fixed status colours are fine here.
const STYLE = {
  off: "bg-muted text-foreground",
  never: "bg-amber-100 text-amber-900",
  stale: "bg-amber-100 text-amber-900",
  ok: "bg-green-100 text-green-900",
  mismatch: "bg-red-100 text-red-900",
  failed: "bg-red-100 text-red-900",
} as const;

export function FeeCheckBadge({ check }: { check: SchoolSummary["fee_check"] }) {
  const t = getT();
  const { state, problems } = feeCheckStatus(check);
  const more = state === "failed" && problems > 0 ? ` · ${t("platform.feeCheck.mismatch", { count: String(problems) })}` : "";
  const old = (state === "mismatch" || state === "failed") && check?.stale ? ` · ${t("platform.feeCheck.stale")}` : "";
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", STYLE[state])}>
      {t(`platform.feeCheck.${state}`, { count: String(problems) })}
      {more}
      {old}
    </span>
  );
}
