import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { requireRole } from "@/lib/session";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";
import { getSchoolData } from "@/mocks/school-data";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const role = await requireRole(["admin", "accountant"]);
  const school = await getCurrentTenant();
  return (
    <AppShell role={role} school={school}>
      {/* Only this school's data goes to the browser. */}
      <SchoolStoreProvider initial={getSchoolData(school.tenant.slug)} role={role} modules={enabledModules(school)}>
        {children}
      </SchoolStoreProvider>
    </AppShell>
  );
}
