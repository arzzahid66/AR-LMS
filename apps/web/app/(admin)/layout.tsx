import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { logout } from "@/lib/auth/actions";
import { requireUser, sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { isParentOnly } from "@/lib/parent/rules";
import { attendanceHref, settingsItems } from "@/lib/school/permissions";
import { requireRole } from "@/lib/session";
import { enabledModules, getCurrentTenant, isApiMode } from "@/lib/tenant";
import { getSchoolData } from "@/mocks/school-data";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  if (isApiMode()) return <ApiAdminLayout>{children}</ApiAdminLayout>;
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

// API mode: the menu follows the signed-in user's permissions (GET /auth/me). A user with nothing to open here
// goes back to the signed-in home. The API is the real check.
async function ApiAdminLayout({ children }: { children: ReactNode }) {
  const t = getT();
  const me = await requireUser("/admin/settings");
  if (isParentOnly(me.roles)) redirect("/parent");
  const school = await getCurrentTenant();
  // Menu items follow permissions; /auth/me already hides students / academics / staff when module `students` is off.
  const has = (key: string) => me.permissions.includes(key);
  const attendance = attendanceHref(me.permissions);
  const staffDay = has("staff.view") && enabledModules(school).includes("attendance");
  const menu = [
    { href: "/home", label: t("nav.home") },
    ...(has("students.view") ? [{ href: "/admin/students", label: t("nav.students") }] : []),
    ...(has("academics.view") ? [{ href: "/admin/academics", label: t("nav.academics") }] : []),
    ...(attendance ? [{ href: attendance, label: t("nav.attendance") }] : []),
    // The office reaches staff attendance through the Attendance page's tabs; anyone else gets its own entry.
    ...(staffDay && attendance !== "/admin/attendance" ? [{ href: "/admin/attendance/staff", label: t("nav.staffAttendance") }] : []),
    ...(has("fees.view") ? [{ href: "/admin/fees", label: t("nav.fees") }] : []),
    ...(has("staff.view") ? [{ href: "/admin/staff", label: t("nav.staff") }] : []),
    ...(settingsItems(me.permissions).length > 0 ? [{ href: "/admin/settings", label: t("nav.settings") }] : []),
  ];
  if (menu.length === 1) redirect("/home");
  return (
    <AppShell role="admin" school={school} admin={me.username} menu={menu} signOutAction={logout} owner={await sessionOwner(me.id)}>
      {children}
    </AppShell>
  );
}
