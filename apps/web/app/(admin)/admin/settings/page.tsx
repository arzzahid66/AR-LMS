import Link from "next/link";
import { SectionPlaceholder } from "@/components/section-placeholder";
import { PageHeader } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { settingsItems } from "@/lib/school/permissions";
import { isApiMode } from "@/lib/tenant";

export default async function Page() {
  // Mock mode (prototype): the placeholder, as before. API mode: the real settings menu.
  if (!isApiMode()) return <SectionPlaceholder section="settings" />;
  const t = getT();
  const me = await requireUser("/admin/settings");
  const items = settingsItems(me.permissions);
  return (
    <>
      <PageHeader title={t("nav.settings")} description={t("sch.settings.intro")} />
      {items.length === 0 ? <p className="text-sm text-muted-foreground">{t("sch.settings.none")}</p> : null}
      <ul className="grid gap-3 md:grid-cols-2">
        {items.map((item) => (
          <li key={item.section}>
            <Link href={`/admin/settings/${item.section}`} className="block min-h-11 rounded-xl hover:bg-muted">
              <Card>
                <CardTitle>{t(item.titleKey)}</CardTitle>
                <CardDescription>{t(item.descKey)}</CardDescription>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
