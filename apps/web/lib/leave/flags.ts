import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** Leave requests exist for a school only with both flags and the attendance module (M3). */
export function leaveEnabled(school: ShellTenant): boolean {
  const flags = school.feature_flags;
  return flags.includes("leave_requests") && flags.includes("parent_portal") && enabledModules(school).includes("attendance");
}
