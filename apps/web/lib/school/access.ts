import "server-only";
import { notFound } from "next/navigation";
import { requireUser, type Me } from "@/lib/auth/api";
import { isApiMode } from "@/lib/tenant";

/** The signed-in user for a school settings page. These screens exist in API mode only (mock mode: 404). */
export async function settingsUser(path: string): Promise<Me> {
  if (!isApiMode()) notFound();
  return requireUser(path);
}
