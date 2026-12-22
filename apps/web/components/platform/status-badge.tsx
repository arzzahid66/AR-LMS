import { getT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { TenantStatus } from "@/mocks/tenants";

// Platform console only (never school-facing), so fixed status colours are fine here.
const STYLE: Record<TenantStatus, string> = {
  trial: "bg-amber-100 text-amber-900",
  active: "bg-green-100 text-green-900",
  suspended: "bg-red-100 text-red-900",
};

export function StatusBadge({ status }: { status: TenantStatus }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium", STYLE[status])}>
      {getT()(`status.${status}`)}
    </span>
  );
}
