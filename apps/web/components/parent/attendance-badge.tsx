import { getT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { AttendanceStatus } from "@/mocks/school-types";

export const ATTENDANCE_TONE: Record<AttendanceStatus, string> = {
  present: "bg-success text-success-foreground",
  absent: "bg-danger text-danger-foreground",
  late: "bg-warning text-warning-foreground",
  leave: "bg-muted text-muted-foreground",
};

export function AttendanceBadge({ status }: { status: AttendanceStatus }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium", ATTENDANCE_TONE[status])}>
      {getT()(`att.status.${status}`)}
    </span>
  );
}
