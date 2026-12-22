import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { AppShell } from "@/components/app-shell";
import { getT } from "@/lib/i18n";
import { requireRole } from "@/lib/session";

// No school manifest, icons or theme colour on our console (it must not install as a school's app).
export const metadata: Metadata = {
  title: getT()("shell.platformConsole"),
  manifest: null,
  icons: null,
  appleWebApp: null,
};
export const viewport: Viewport = { themeColor: "#171717" };

// Our Super Admin console (RULES R9). In production it is never reachable from a school's portal.
export default async function PlatformLayout({ children }: { children: ReactNode }) {
  const role = await requireRole(["super_admin"]);
  return (
    <AppShell role={role} school={null}>
      {children}
    </AppShell>
  );
}
