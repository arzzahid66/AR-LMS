import { Suspense, type ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { ParentAlertsSync } from "@/components/parent/api-alerts";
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
// (flag off) or without the child list (module `students` off): the API says 403, and the parent gets
// one page and the sign-out button.
async function ApiParentLayout({ children }: { children: ReactNode }) {
  const t = getT();
  const me = await parentUser("/parent");
  const school = await getCurrentTenant();
  const off = (await getChildren()).kind === "forbidden";
  const modules = enabledModules(school);
  const noList = school.feature_flags.includes("parent_portal") && !modules.includes("students");
  const menu = off
    ? []
    : [
        { href: "/parent", label: t("nav.home") },
        ...(modules.includes("attendance") ? [{ href: "/parent/attendance", label: t("nav.attendance") }] : []),
        ...(modules.includes("fees") ? [{ href: "/parent/fees", label: t("nav.fees") }] : []),
        { href: "/parent/more", label: t("pp.more") },
      ];
  return (
    <AppShell role="parent" school={school} menu={menu} keepParam="child" signOutAction={logout} owner={await sessionOwner(me.id)}>
      {off ? (
        <Card role="alert" className="max-w-md">
          <CardTitle>{t(noList ? "pp.noList.title" : "pp.off.title")}</CardTitle>
          <CardDescription>{t(noList ? "pp.noList.body" : "pp.off.body")}</CardDescription>
        </Card>
      ) : (
        <>
          {/* Re-sending this phone to the school must not hold back the page. */}
          <Suspense fallback={null}>
            <ParentAlertsSync />
          </Suspense>
          {children}
        </>
      )}
    </AppShell>
  );
}
