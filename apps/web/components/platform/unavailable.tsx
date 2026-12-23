import { Card } from "@/components/ui/card";
import { getT } from "@/lib/i18n";

/** The platform API did not answer (API mode). Pages show this instead of crashing. */
export function PlatformUnavailable() {
  const t = getT();
  return (
    <Card role="alert" className="border-danger-foreground/30 bg-danger text-danger-foreground">
      <p className="font-semibold">{t("platform.err.unavailableTitle")}</p>
      <p className="mt-1 text-sm">{t("platform.err.unavailable")}</p>
    </Card>
  );
}
