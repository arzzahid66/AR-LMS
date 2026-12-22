import { getT } from "@/lib/i18n";
import { PLATFORM_NAME } from "@/lib/platform";

export function PoweredBy() {
  return (
    <p className="px-4 py-3 text-center text-xs text-muted-foreground">
      {getT()("app.poweredBy", { name: PLATFORM_NAME })}
    </p>
  );
}
