import Link from "next/link";
import { LoadProblem } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { attendanceErrorKey } from "@/lib/roll-call/errors";
import { STATUSES, type Status } from "@/lib/roll-call/sheet";
import type { SResult } from "@/lib/school/api";
import { cn } from "@/lib/utils";

export const STATUS_TONE: Record<Status, string> = {
  P: "bg-success text-success-foreground",
  A: "bg-danger text-danger-foreground",
  L: "bg-warning text-warning-foreground",
  LV: "bg-muted text-foreground",
  HD: "bg-primary/10 text-foreground",
};

export function StatusChips({ counts, hideZero }: { counts: Record<Status, number>; hideZero?: boolean }) {
  const t = getT();
  return (
    <span className="flex flex-wrap gap-1.5 text-xs font-medium">
      {STATUSES.filter((s) => !hideZero || counts[s] > 0).map((s) => (
        <span key={s} className={cn("rounded-full px-2 py-0.5", STATUS_TONE[s])}>
          {t(`rc.status.${s}`)}: {counts[s]}
        </span>
      ))}
    </span>
  );
}

/** A page whose data call was refused: the attendance reason in plain words, else the shared load states. */
export function AttendanceProblem({ result, back }: { result: Exclude<SResult<unknown>, { kind: "ok" }>; back?: { href: string; label: string } }) {
  const t = getT();
  const key = result.kind === "invalid" ? attendanceErrorKey(result.detail) : null;
  if (!key) return <LoadProblem result={result} />;
  return (
    <Card role="alert" className="flex flex-col items-start gap-3">
      <CardDescription>{t(key)}</CardDescription>
      {back ? (
        <Link href={back.href} className={buttonVariants({ variant: "outline" })}>
          {back.label}
        </Link>
      ) : null}
    </Card>
  );
}
