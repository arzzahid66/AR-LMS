import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { requireRole } from "@/lib/session";
import { getCurrentTenant } from "@/lib/tenant";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const role = await requireRole(["admin", "accountant"]);
  return (
    <AppShell role={role} school={await getCurrentTenant()}>
      {children}
    </AppShell>
  );
}
