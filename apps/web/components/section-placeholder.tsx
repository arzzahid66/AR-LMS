import { notFound } from "next/navigation";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { navFor } from "@/lib/nav";
import { getRole } from "@/lib/session";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";

/** Placeholder for a menu section. 404 when the role has no such menu item or the module is off. */
export async function SectionPlaceholder({ section }: { section: string }) {
  const t = getT();
  const role = await getRole();
  if (!role) notFound();
  const school = await getCurrentTenant();
  const enabled = role === "super_admin" ? [] : enabledModules(school);
  const item = navFor(role, enabled).find((i) => i.section === section);
  if (!item) notFound();
  return (
    <Card>
      <CardTitle>{t(item.labelKey)}</CardTitle>
      <CardDescription>{t("placeholder.body")}</CardDescription>
    </Card>
  );
}
