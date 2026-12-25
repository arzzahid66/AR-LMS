import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { logout } from "@/lib/auth/actions";
import { requireUser, sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { isParentOnly } from "@/lib/parent/rules";
import { can } from "@/lib/school/permissions";
import { requireRole } from "@/lib/session";
import { enabledModules, getCurrentTenant, isApiMode } from "@/lib/tenant";
import { teacherView } from "@/lib/views";
import { getSchoolData } from "@/mocks/school-data";

export default async function TeacherLayout({ children }: { children: ReactNode }) {
  if (isApiMode()) return <ApiTeacherLayout>{children}</ApiTeacherLayout>;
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

// API mode: /auth/me decides. Without attendance.view (no permission, or the module is off) there is nothing here.
async function ApiTeacherLayout({ children }: { children: ReactNode }) {
  const t = getT();
  const me = await requireUser("/teacher");
  if (isParentOnly(me.roles)) redirect("/parent");
  if (!can(me.permissions, "attendance.view")) redirect("/home");
  const school = await getCurrentTenant();
  const menu = [
    { href: "/home", label: t("nav.home") },
    { href: "/teacher", label: t("nav.attendance") },
    ...(can(me.permissions, "students.view") ? [{ href: "/admin/students", label: t("nav.students") }] : []),
  ];
  return (
    <AppShell role="teacher" school={school} admin={me.username} menu={menu} signOutAction={logout} owner={await sessionOwner(me.id)}>
      {children}
    </AppShell>
  );
}
