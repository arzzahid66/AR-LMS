"use client";

import { useLinkStatus } from "next/link";
import { getT } from "@/lib/i18n";

/**
 * Inside a <Link> (which must be `relative`): shows the tap was taken. Another child, month or page of the
 * same screen does not show loading.tsx, so on a slow network nothing else would change.
 */
export function LinkPending() {
  if (!useLinkStatus().pending) return null;
  return (
    <span role="status" className="absolute inset-0 animate-pulse rounded-[inherit] bg-current opacity-20">
      <span className="sr-only">{getT()("app.loading")}</span>
    </span>
  );
}
