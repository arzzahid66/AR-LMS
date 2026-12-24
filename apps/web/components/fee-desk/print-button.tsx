"use client";

import { Button } from "@/components/ui/button";
import { getT } from "@/lib/i18n";

export function PrintButton({ label }: { label?: string }) {
  return (
    <Button type="button" onClick={() => window.print()}>
      {label ?? getT()("fd.receipt.print")}
    </Button>
  );
}
