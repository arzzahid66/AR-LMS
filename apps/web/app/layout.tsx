import type { CSSProperties, ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { TenantStatusPage } from "@/components/tenant-status";
import { getDir, getLocale, getT } from "@/lib/i18n";
import { isPlatformRequest } from "@/lib/platform/request";
import { getTenantResult } from "@/lib/tenant";
import { DEFAULT_PRIMARY } from "@/lib/tenant-map";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  if (await isPlatformRequest()) return { title: getT()("shell.platformConsole"), manifest: null, icons: null }; // never a school's identity
  const result = await getTenantResult();
  if (result.kind !== "ok") return { title: getT()(`tenantStatus.${result.kind}.title`), manifest: null };
  const { tenant, branding } = result.school;
  return {
    title: tenant.name,
    applicationName: branding.short_name,
    manifest: `/manifest/${tenant.slug}`,
    // iOS ignores SVG home-screen icons, so "apple" uses the PNG icon route.
    icons: { icon: branding.logo_url ?? `/manifest/${tenant.slug}/icon/192`, apple: `/manifest/${tenant.slug}/icon/180` },
    appleWebApp: { capable: true, title: branding.short_name, statusBarStyle: "default" },
  };
}

export async function generateViewport(): Promise<Viewport> {
  if (await isPlatformRequest()) return { width: "device-width", initialScale: 1, themeColor: "#171717" };
  const result = await getTenantResult();
  const themeColor = result.kind === "ok" ? result.school.branding.primary_color : DEFAULT_PRIMARY;
  return { width: "device-width", initialScale: 1, themeColor };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = getLocale();
  // The Super Admin host has no school: no tenant lookup, no school theme (a school outage must not hide the console).
  if (await isPlatformRequest()) {
    return (
      <html lang={locale} dir={getDir(locale)}>
        <body className="min-h-dvh antialiased">{children}</body>
      </html>
    );
  }
  const result = await getTenantResult();
  // White-label theme: the school's colours become CSS variables (RULES R5.4).
  const theme =
    result.kind === "ok"
      ? ({
          "--primary": result.school.branding.primary_color,
          "--primary-foreground": result.school.branding.primary_foreground_color,
        } as CSSProperties)
      : undefined;

  return (
    <html lang={locale} dir={getDir(locale)} style={theme}>
      <body className="min-h-dvh antialiased">
        {/* Unknown / suspended school or API down: a neutral page, never another school's portal. */}
        {result.kind === "ok" ? children : <TenantStatusPage kind={result.kind} />}
      </body>
    </html>
  );
}
