import "server-only";
import { notFound, redirect } from "next/navigation";
import { requireUser, type Me } from "@/lib/auth/api";
import { isParentOnly } from "@/lib/parent/rules";
import { isApiMode } from "@/lib/tenant";

/** The signed-in staff user for an office page; a parent goes to the parent app. These screens exist in API mode only (mock mode: 404). */
export async function settingsUser(path: string): Promise<Me> {
  if (!isApiMode()) notFound();
  const me = await requireUser(path);
  if (isParentOnly(me.roles)) redirect("/parent");
  return me;
}
