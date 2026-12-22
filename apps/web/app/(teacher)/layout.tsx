import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { requireRole } from "@/lib/session";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";
import { teacherView } from "@/lib/views";
import { getSchoolData } from "@/mocks/school-data";

export default async function TeacherLayout({ children }: { children: ReactNode }) {
  const role = await requireRole(["teacher"]);
  const school = await getCurrentTenant();
  return (
    <AppShell role={role} school={school}>
      {/* Only the teacher's own sections go to the browser. */}
      <SchoolStoreProvider initial={teacherView(getSchoolData(school.tenant.slug))} role={role} modules={enabledModules(school)}>
        {children}
      </SchoolStoreProvider>
    </AppShell>
  );
}
