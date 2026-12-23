import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { logout } from "@/lib/auth/actions";
import { requireUser } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { settingsItems } from "@/lib/school/permissions";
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

// API mode: the menu follows the signed-in user's permissions (GET /auth/me). Only Settings exists here
// so far; a user with no settings permission goes back to the signed-in home. The API is the real check.
async function ApiAdminLayout({ children }: { children: ReactNode }) {
  const t = getT();
  const me = await requireUser("/admin/settings");
  const school = await getCurrentTenant();
  if (settingsItems(me.permissions).length === 0) redirect("/home");
  const menu = [
    { href: "/home", label: t("nav.home") },
    { href: "/admin/settings", label: t("nav.settings") },
  ];
  return (
    <AppShell role="admin" school={school} admin={me.username} menu={menu} signOutAction={logout}>
      {children}
    </AppShell>
  );
}
