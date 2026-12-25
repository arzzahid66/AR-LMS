import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { requireUser, type Me } from "@/lib/auth/api";
import { hasParentRole, isParentOnly } from "@/lib/parent/rules";
import { scall, signal } from "@/lib/school/api";

/**
 * The signed-in parent for a parent page (API mode). Anyone else goes to their own home. Every page asks
 * for itself: a layout does not run again on navigation.
 */
export async function parentUser(path: string): Promise<Me> {
  const me = await requireUser(path);
  if (!hasParentRole(me.roles) || !isParentOnly(me.roles)) redirect("/home");
  return me;
}

/** The parent's own children; 403 when the school has the parent app off. Once per request. */
export const getChildren = cache(() => scall((c) => c.GET("/api/v1/parent/children", { cache: "no-store", signal: signal() })));
