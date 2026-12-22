import type { CSSProperties, ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { getDir, getLocale } from "@/lib/i18n";
import { getCurrentTenant } from "@/lib/tenant";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const { tenant, branding } = await getCurrentTenant();
  return {
    title: tenant.name,
    applicationName: branding.short_name,
    manifest: `/manifest/${tenant.slug}`,
    // iOS ignores SVG home-screen icons, so "apple" uses the PNG icon route.
    icons: { icon: branding.logo_url, apple: `/manifest/${tenant.slug}/icon/180` },
    appleWebApp: { capable: true, title: branding.short_name, statusBarStyle: "default" },
  };
}

export async function generateViewport(): Promise<Viewport> {
  const { branding } = await getCurrentTenant();
  return { width: "device-width", initialScale: 1, themeColor: branding.primary_color };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { branding } = await getCurrentTenant();
  const locale = getLocale();
  // White-label theme: the school's colours become CSS variables (RULES R5.4).
  const theme = {
    "--primary": branding.primary_color,
    "--primary-foreground": branding.primary_foreground_color,
  } as CSSProperties;

  return (
    <html lang={locale} dir={getDir(locale)} style={theme}>
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}
