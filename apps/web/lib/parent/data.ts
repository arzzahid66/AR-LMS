import "server-only";
import { cache } from "react";
import type { components } from "@fss/api-client";
import { notFound, redirect } from "next/navigation";
import { requireUser, type Me } from "@/lib/auth/api";
import { hasParentRole, isParentOnly } from "@/lib/parent/rules";
import { scall, signal } from "@/lib/school/api";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";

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

export type Child = components["schemas"]["ParentChild"];
export type Challan = components["schemas"]["ParentChallan"];
export type Payment = components["schemas"]["ParentPayment"];

/** This login's alert settings (flag `attendance_alerts`). Once per request. */
export const getAlerts = cache(() => scall((c) => c.GET("/api/v1/parent/alerts", { cache: "no-store", signal: signal() })));

const init = () => ({ cache: "no-store" as const, signal: signal() });
const of = (student_id: string) => ({ ...init(), params: { path: { student_id } } });

export const getToday = (child: string) => scall((c) => c.GET("/api/v1/parent/children/{student_id}/attendance/today", of(child)));
export const getMonth = (child: string, month: string | undefined) =>
  scall((c) => c.GET("/api/v1/parent/children/{student_id}/attendance", { ...init(), params: { path: { student_id: child }, query: { month } } }));
export const getLeave = (child: string, page: number) =>
  scall((c) => c.GET("/api/v1/parent/children/{student_id}/leave-requests", { ...init(), params: { path: { student_id: child }, query: { page } } }));
export const getFees = (child: string) => scall((c) => c.GET("/api/v1/parent/children/{student_id}/fees", of(child)));
export const getChallans = (child: string, page: number) =>
  scall((c) => c.GET("/api/v1/parent/children/{student_id}/challans", { ...init(), params: { path: { student_id: child }, query: { page } } }));
export const getPayments = (child: string, page: number) =>
  scall((c) => c.GET("/api/v1/parent/children/{student_id}/payments", { ...init(), params: { path: { student_id: child }, query: { page } } }));
export const getChallan = (child: string, challan_id: string) =>
  scall((c) => c.GET("/api/v1/parent/children/{student_id}/challans/{challan_id}", { ...init(), params: { path: { student_id: child, challan_id } } }));

/** "Page not found" for a part whose module is off for the school (the API refuses it too). */
export async function requireModule(key: "attendance" | "fees"): Promise<void> {
  if (!enabledModules(await getCurrentTenant()).includes(key)) notFound();
}
