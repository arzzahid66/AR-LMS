import { getT } from "@/lib/i18n";
import type { FeeStatus } from "@/lib/fees";
import { cn } from "@/lib/utils";
import type { StudentStatus } from "@/mocks/school-types";

const TONE = {
  success: "bg-success text-success-foreground",
  warning: "bg-warning text-warning-foreground",
  danger: "bg-danger text-danger-foreground",
  neutral: "bg-muted text-muted-foreground",
};

const FEE_TONE: Record<FeeStatus, keyof typeof TONE> = { paid: "success", partial: "warning", issued: "neutral", overdue: "danger" };
const STUDENT_TONE: Record<StudentStatus, keyof typeof TONE> = { active: "success", inactive: "neutral", alumni: "neutral" };

function Badge({ tone, children }: { tone: keyof typeof TONE; children: string }) {
  return <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium", TONE[tone])}>{children}</span>;
}

export function FeeStatusBadge({ status }: { status: FeeStatus }) {
  return <Badge tone={FEE_TONE[status]}>{getT()(`feeStatus.${status}`)}</Badge>;
}

export function StudentStatusBadge({ status }: { status: StudentStatus }) {
  return <Badge tone={STUDENT_TONE[status]}>{getT()(`studentStatus.${status}`)}</Badge>;
}
