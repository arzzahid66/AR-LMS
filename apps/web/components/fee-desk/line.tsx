import { formatRupees } from "@/lib/money";
import { cn } from "@/lib/utils";

/** An amount for use inside a sentence or a row: "Rs" never wraps away from its number. */
export const rupees = (minor: number) => formatRupees(minor).replace(" ", "\u00a0");

/** One "label ... value" line. An amount stays on one line; long text (name, reference) wraps. */
export function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const money = /^-?Rs\s/.test(value);
  return (
    <div className={cn("flex items-start justify-between gap-3 text-sm", strong && "text-base font-semibold")}>
      <dt className={money ? "min-w-0 break-words" : "shrink-0"}>{label}</dt>
      <dd className={cn("text-end tabular-nums", money ? "shrink-0 whitespace-nowrap" : "min-w-0 [overflow-wrap:anywhere]")}>{value}</dd>
    </div>
  );
}
