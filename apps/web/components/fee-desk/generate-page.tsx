import { FeeProblem } from "@/components/fee-desk/bits";
import { GenerateForm, type ClassChoice } from "@/components/fee-desk/generate-form";
import { NoAccess, PageHeader } from "@/components/school/bits";
import { Card, CardDescription } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

export async function ApiGeneratePage() {
  const t = getT();
  const me = await settingsUser("/admin/fees/generate");
  if (!can(me.permissions, "fees.manage")) return <NoAccess />;
  const get = { cache: "no-store" as const, signal: signal() };
  const [classes, heads, sections, today] = await Promise.all([
    scall((c) => c.GET("/api/v1/fees/structures", get)),
    scall((c) => c.GET("/api/v1/fees/heads", get)),
    // Sections come from the students module; without it (or its permission) a whole class is generated.
    scall((c) => c.GET("/api/v1/students/sections", get)),
    scall((c) => c.GET("/api/v1/fees/collections/today", get)),
  ]);
  if (classes.kind !== "ok") return <FeeProblem result={classes} />;
  if (heads.kind !== "ok") return <FeeProblem result={heads} />;
  if (today.kind !== "ok") return <FeeProblem result={today} />;

  const choices: ClassChoice[] = classes.data
    .filter((c) => c.editable)
    .map((c) => ({
      id: c.class_id,
      name: c.class_name,
      sections: sections.kind === "ok" ? sections.data.filter((s) => s.class_id === c.class_id).map((s) => ({ id: s.id, name: s.name })) : [],
      extras: heads.data.filter((h) => h.is_active && h.frequency !== "monthly" && c.items.some((i) => i.fee_head_id === h.id)).map((h) => ({ id: h.id, name: h.name })),
    }));

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={t("fees.generate")} back={{ href: "/admin/fees", label: t("fd.backFees") }} />
      {choices.length === 0 ? (
        <Card>
          <CardDescription>{t("fd.setup.noClasses")}</CardDescription>
        </Card>
      ) : (
        <GenerateForm classes={choices} today={today.data.date} />
      )}
    </div>
  );
}
