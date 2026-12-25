import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { logout } from "@/lib/auth/actions";
import { sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { getChildren, parentUser } from "@/lib/parent/data";
import { ChildProvider } from "@/components/parent/child-switcher";
import { requireRole } from "@/lib/session";
import { enabledModules, getCurrentTenant, isApiMode } from "@/lib/tenant";
import { parentView } from "@/lib/views";
import { getSchoolData } from "@/mocks/school-data";

export default async function ParentLayout({ children }: { children: ReactNode }) {
  if (isApiMode()) return <ApiParentLayout>{children}</ApiParentLayout>;
  const role = await requireRole(["parent"]);
  const school = await getCurrentTenant();
  return (
    <AppShell role={role} school={school}>
      {/* Only this parent's own children go to the browser. */}
      <SchoolStoreProvider initial={parentView(getSchoolData(school.tenant.slug))} role={role} modules={enabledModules(school)}>
        <ChildProvider>{children}</ChildProvider>
      </SchoolStoreProvider>
    </AppShell>
  );
}

// API mode: the real parent app. No mock data is read or sent here. A school without the parent app
// (flag or module off: the API says 403) gets one page and the sign-out button.
async function ApiParentLayout({ children }: { children: ReactNode }) {
  const t = getT();
  const me = await parentUser("/parent");
  const school = await getCurrentTenant();
  const off = (await getChildren()).kind === "forbidden";
  const menu = off
    ? []
    : [
        { href: "/parent", label: t("nav.home") },
        { href: "/parent/more", label: t("pp.more") },
      ];
  return (
    <AppShell role="parent" school={school} menu={menu} signOutAction={logout} owner={await sessionOwner(me.id)}>
      {off ? (
        <Card role="alert" className="max-w-md">
          <CardTitle>{t("pp.off.title")}</CardTitle>
          <CardDescription>{t("pp.off.body")}</CardDescription>
        </Card>
      ) : (
        children
      )}
    </AppShell>
  );
}
