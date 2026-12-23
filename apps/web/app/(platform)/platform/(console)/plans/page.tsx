import { PlanForm, type PlanView } from "@/components/platform/plan-forms";
import { PlatformUnavailable } from "@/components/platform/unavailable";
import { SectionPlaceholder } from "@/components/section-placeholder";
import { getT } from "@/lib/i18n";
import { load } from "@/lib/platform/api";
import { isApiMode } from "@/lib/tenant";

// Plans = bundles of modules + a student limit. Real screen in API mode only (the prototype has no plans menu).
export default async function PlansPage() {
  if (!isApiMode()) return <SectionPlaceholder section="plans" />;
  const t = getT();
  const plans = await load((c) => c.GET("/platform/v1/plans", { cache: "no-store" }));
  const views: PlanView[] | null =
    plans?.map((p) => ({
      id: p.id,
      key: p.key,
      name: p.name,
      isActive: p.is_active,
      modules: Object.keys(p.modules),
      studentsCap: typeof p.limits.students_cap === "number" ? p.limits.students_cap : null,
    })) ?? null;
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t("platform.plans.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("platform.plans.hint")}</p>
      </div>
      {views ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {views.length === 0 ? <p className="text-sm">{t("platform.plans.none")}</p> : null}
          {views.map((p) => (
            <PlanForm key={p.id} plan={p} />
          ))}
          <PlanForm />
        </div>
      ) : (
        <PlatformUnavailable />
      )}
    </div>
  );
}
