import { formatDate } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import type { LeaveStatus } from "@/lib/leave/rules";

// Shared by the parent's and the school's leave screens.
export const LEAVE_TONE: Record<LeaveStatus, string> = {
  pending: "bg-warning text-warning-foreground",
  approved: "bg-success text-success-foreground",
  rejected: "bg-danger text-danger-foreground",
  withdrawn: "bg-muted text-foreground",
};

export function leaveDays(t: Translate, r: { from_date: string; to_date: string; days: number }): string {
  if (r.days === 1) return t("lv.oneDay", { date: formatDate(r.from_date) });
  return t("lv.days", { from: formatDate(r.from_date), to: formatDate(r.to_date), days: String(r.days) });
}
