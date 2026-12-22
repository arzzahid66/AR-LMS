"use client";

import { cn } from "@/lib/utils";

/** On/off switch (button role="switch"). The whole 44px-tall button is the touch target. */
export function Switch({
  checked,
  onCheckedChange,
  label,
  stateLabel,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  stateLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onCheckedChange(!checked)}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center gap-2 rounded-md px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="w-6 text-end text-muted-foreground">{stateLabel}</span>
      <span className={cn("flex h-6 w-11 items-center rounded-full p-0.5 transition-colors", checked ? "bg-primary" : "bg-neutral-300")}>
        <span
          className={cn(
            "size-5 rounded-full bg-white shadow transition-transform",
            checked ? "translate-x-5 rtl:-translate-x-5" : "translate-x-0",
          )}
        />
      </span>
    </button>
  );
}
