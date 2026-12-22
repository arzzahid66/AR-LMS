import { getT } from "@/lib/i18n";
import type { TenantResult } from "@/lib/tenant";

/** Shown instead of the app when the school can't be loaded. Neutral (no school branding). */
export function TenantStatusPage({ kind }: { kind: Exclude<TenantResult["kind"], "ok"> }) {
  const t = getT();
  return (
    <main role={kind === "unavailable" ? "alert" : undefined} className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-3 p-6">
      <h1 className="text-xl font-semibold">{t(`tenantStatus.${kind}.title`)}</h1>
      <p className="text-sm text-muted-foreground">{t(`tenantStatus.${kind}.body`)}</p>
      {kind === "unavailable" ? (
        // A plain GET form: a full reload asks the server again.
        <form>
          <button
            type="submit"
            className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
          >
            {t("app.retry")}
          </button>
        </form>
      ) : null}
    </main>
  );
}
