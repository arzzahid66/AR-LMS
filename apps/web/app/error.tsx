"use client";

import { Button } from "@/components/ui/button";
import { getT } from "@/lib/i18n";

export default function Error({ reset }: { error: Error; reset: () => void }) {
  const t = getT();
  return (
    <div role="alert" className="mx-auto max-w-md p-6">
      <h1 className="text-lg font-semibold">{t("app.errorTitle")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("app.errorBody")}</p>
      <Button className="mt-4" onClick={reset}>
        {t("app.retry")}
      </Button>
    </div>
  );
}
