"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { getT } from "@/lib/i18n";

/** Copies text to the clipboard (browser only; the text is already on this page). */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const t = getT();
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false); // clipboard blocked: the password is visible, copy it by hand
        }
      }}
    >
      {copied ? t("platform.copied") : t("platform.copy")}
    </Button>
  );
}
