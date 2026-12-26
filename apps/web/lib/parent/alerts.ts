import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** Parent alerts exist for a school only with both flags and the attendance module (M3). */
export function alertsEnabled(school: ShellTenant): boolean {
  const flags = school.feature_flags;
  return flags.includes("attendance_alerts") && flags.includes("parent_portal") && enabledModules(school).includes("attendance");
}
