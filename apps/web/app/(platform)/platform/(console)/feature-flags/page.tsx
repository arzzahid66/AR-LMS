import { FlagsList, type FlagRow } from "@/components/platform/flags-list";
import { PrototypeNote } from "@/components/platform/prototype-note";
import { ApiFlags } from "@/components/platform/api-flags";
import { PlatformUnavailable } from "@/components/platform/unavailable";
import { getT } from "@/lib/i18n";
import { load } from "@/lib/platform/api";
import { isApiMode } from "@/lib/tenant";
import { mockFeatureFlagTenants, mockFeatureFlags, mockPlatformSchools } from "@/mocks/platform";

// Planned API: GET /platform/feature-flags (with pilot tenant ids); PATCH stage / pilot schools.
export default async function FeatureFlagsPage() {
  const t = getT();
  if (isApiMode()) {
    const flags = await load((c) => c.GET("/platform/v1/flags", { cache: "no-store" }));
    const schools = await load((c) => c.GET("/platform/v1/schools", { params: { query: { limit: 100 } }, cache: "no-store" }));
    return (
      <div className="flex flex-col gap-4">
        <div>
          <h1 className="text-xl font-semibold">{t("flags.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("flags.hint")}</p>
        </div>
        {flags && schools ? (
          <ApiFlags
            flags={flags.map((f) => ({ key: f.key, description: f.description, stage: f.stage, pilotIds: f.pilot_schools.map((p) => p.id) }))}
            schools={schools.items.map((s) => ({ id: s.id, name: s.name }))}
          />
        ) : (
          <PlatformUnavailable />
        )}
      </div>
    );
  }
  const flags: FlagRow[] = mockFeatureFlags.map((f) => ({
    ...f,
    pilotTenantIds: mockFeatureFlagTenants.filter((ft) => ft.flag_key === f.key).map((ft) => ft.tenant_id),
  }));
  const schools = mockPlatformSchools.map((s) => ({ id: s.tenant.id, name: s.tenant.name }));
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t("flags.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("flags.hint")}</p>
      </div>
      <PrototypeNote />
      <FlagsList flags={flags} schools={schools} />
    </div>
  );
}
