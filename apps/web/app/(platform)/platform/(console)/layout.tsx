import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { platformLogout } from "@/lib/platform/actions";
import { requireAdmin } from "@/lib/platform/api";
import { requireRole } from "@/lib/session";
import { isApiMode } from "@/lib/tenant";

// Signed-in console pages. Mock mode: the prototype role cookie. API mode: the platform session (password + code).
export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  if (isApiMode()) {
    const me = await requireAdmin();
    return (
      <AppShell role="super_admin" school={null} admin={me.email} signOutAction={platformLogout}>
        {children}
      </AppShell>
    );
  }
  const role = await requireRole(["super_admin"]);
  return (
    <AppShell role={role} school={null}>
      {children}
    </AppShell>
  );
}
