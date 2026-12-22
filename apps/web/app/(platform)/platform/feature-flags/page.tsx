import { FlagsList, type FlagRow } from "@/components/platform/flags-list";
import { PrototypeNote } from "@/components/platform/prototype-note";
import { getT } from "@/lib/i18n";
import { mockFeatureFlagTenants, mockFeatureFlags, mockPlatformSchools } from "@/mocks/platform";

// Planned API: GET /platform/feature-flags (with pilot tenant ids); PATCH stage / pilot schools.
export default function FeatureFlagsPage() {
  const t = getT();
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
