"use client";

import { Button } from "@/components/ui/button";
import { getT } from "@/lib/i18n";

export function PrintButton() {
  return (
    <Button type="button" onClick={() => window.print()}>
      {getT()("fd.receipt.print")}
    </Button>
  );
}
