"use client";

import { Button } from "@/components/ui/button";
import { getT } from "@/lib/i18n";

// Keeps the console header and menu when a platform page fails (often: the platform service is not reachable).
export default function ConsoleError({ reset }: { error: Error; reset: () => void }) {
  const t = getT();
  return (
    <div role="alert" className="max-w-md">
      <h1 className="text-lg font-semibold">{t("app.errorTitle")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("platform.err.unavailable")}</p>
      <Button className="mt-4" onClick={reset}>
        {t("app.retry")}
      </Button>
    </div>
  );
}
