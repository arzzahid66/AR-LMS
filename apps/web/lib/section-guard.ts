import { notFound } from "next/navigation";
import { navFor } from "@/lib/nav";
import { getRole } from "@/lib/session";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";

/** "Page not found" unless the role's menu has this section and its module is on (UI only; the API enforces it from 0B). */
export async function requireSection(section: string): Promise<void> {
  const role = await getRole();
  if (!role) notFound();
  const school = await getCurrentTenant();
  const enabled = role === "super_admin" ? [] : enabledModules(school);
  if (!navFor(role, enabled).some((item) => item.section === section)) notFound();
}
