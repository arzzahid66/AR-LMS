import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { ChildProvider } from "@/components/parent/child-switcher";
import { requireRole } from "@/lib/session";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";
import { parentView } from "@/lib/views";
import { getSchoolData } from "@/mocks/school-data";

export default async function ParentLayout({ children }: { children: ReactNode }) {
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
