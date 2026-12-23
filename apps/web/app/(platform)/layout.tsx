import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { getT } from "@/lib/i18n";
import { isPlatformRequest } from "@/lib/platform/request";
import { isApiMode } from "@/lib/tenant";

// No school manifest, icons or theme colour on our console (it must not install as a school's app).
export const metadata: Metadata = {
  title: getT()("shell.platformConsole"),
  manifest: null,
  icons: null,
  appleWebApp: null,
};
export const viewport: Viewport = { themeColor: "#171717" };

// Our Super Admin console (RULES R9). API mode: only on PLATFORM_HOST (proxy.ts 404s other hosts; this is the second check).
export default async function PlatformLayout({ children }: { children: ReactNode }) {
  if (isApiMode() && !(await isPlatformRequest())) notFound();
  return children;
}
