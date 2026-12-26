import Link from "next/link";
import { ParentAlerts } from "@/components/parent/api-alerts";
import { ChildSwitch, PartFailed, childName, loadChild } from "@/components/parent/api-shared";
import { MARK_TONE } from "@/components/parent/attendance-tones";
import { Pill } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { leaveEnabled } from "@/lib/leave/flags";
import { formatRupees } from "@/lib/money";
import { getFees, getToday, type Child } from "@/lib/parent/data";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

export async function ApiParentHomePage({ childId }: { childId: string | undefined }) {
  const t = getT();
  const { stop, child, items } = await loadChild("/parent", childId);
  if (!child) return stop;
  const school = await getCurrentTenant();
  const modules = enabledModules(school);
  return (
    <div className="flex max-w-md flex-col gap-4 [overflow-wrap:anywhere]">
      <h1 className="sr-only">{t("pp.home")}</h1>
      <ChildSwitch items={items} current={child.id} path="/parent" />
      <ChildCard child={child} />
      {modules.includes("attendance") ? <TodayCard child={child} leave={leaveEnabled(school)} /> : null}
      {modules.includes("fees") ? <FeesCard child={child} /> : null}
      <ParentAlerts home />
    </div>
  );
}

function ChildCard({ child }: { child: Child }) {
  const t = getT();
  const klass = child.class_name ? t("pp.class", { class: child.class_name, section: child.section_name ?? "" }) : null;
  return (
    <Card className="flex flex-col gap-3" data-testid="child-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <CardTitle>
          <bdi>{childName(child)}</bdi>
        </CardTitle>
        {child.status === "active" ? null : <Pill tone="warn">{t(`acd.status.${child.status}`)}</Pill>}
      </div>
      <p className="text-base font-medium">{klass ?? t("pp.noClass")}</p>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">{t("pp.admissionNo")}</dt>
          <dd className="font-medium">{child.admission_no}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("pp.campus")}</dt>
          <dd className="font-medium">{child.branch_name}</dd>
        </div>
      </dl>
      {child.status === "active" ? null : <p className="text-sm text-muted-foreground">{t(`pp.status.${child.status}`)}</p>}
    </Card>
  );
}

async function TodayCard({ child, leave }: { child: Child; leave: boolean }) {
  const t = getT();
  // A child who is not attending is never "not marked yet": only the history link.
  const today = child.status === "active" ? await getToday(child.id) : null;
  return (
    <Card className="flex flex-col gap-3" data-testid="today-card">
      <CardTitle>{t(today ? "pp.today" : "pp.att.title")}</CardTitle>
      {today === null ? null : today.kind !== "ok" ? (
        <PartFailed />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">{formatDate(today.data.date)}</p>
          {today.data.status ? (
            <span className={cn("rounded-full px-3 py-1 text-base font-semibold", MARK_TONE[today.data.status])}>{t(`rc.status.${today.data.status}`)}</span>
          ) : (
            <p className="text-base font-medium">{t("parent.notMarkedYet")}</p>
          )}
        </div>
      )}
      <Link href={`/parent/attendance?child=${child.id}`} className={buttonVariants({ variant: "outline" })}>
        {t("pp.history")}
      </Link>
      {leave && child.status === "active" ? (
        <Link href={`/parent/attendance/leave?child=${child.id}`} className="inline-flex min-h-11 items-center self-center text-sm font-medium underline">
          {t("lv.open")}
        </Link>
      ) : null}
    </Card>
  );
}

async function FeesCard({ child }: { child: Child }) {
  const t = getT();
  const fees = await getFees(child.id);
  return (
    <Card className="flex flex-col gap-3" data-testid="fees-card">
      <CardTitle>{t("pp.fees")}</CardTitle>
      {fees.kind !== "ok" ? <PartFailed /> : <DueSummary fees={fees.data} />}
      <Link href={`/parent/fees?child=${child.id}`} className={buttonVariants({ variant: "outline" })}>
        {t("pp.seeFees")}
      </Link>
    </Card>
  );
}

export function DueSummary({ fees }: { fees: { due_minor: number; overdue_minor: number; next_due_date: string | null } }) {
  const t = getT();
  if (fees.due_minor <= 0) return <p className="text-base font-medium">{t("pp.nothingDue")}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div>
        <p className="text-sm text-muted-foreground">{t("pp.due")}</p>
        <p className="text-2xl font-bold" data-testid="due-amount">
          {formatRupees(fees.due_minor)}
        </p>
        <p className="text-xs text-muted-foreground">{t("pp.dueHint")}</p>
      </div>
      {fees.overdue_minor > 0 ? (
        <p className="rounded-md bg-danger px-3 py-2 text-sm font-semibold text-danger-foreground">{t("pp.overdue", { amount: formatRupees(fees.overdue_minor) })}</p>
      ) : null}
      {fees.next_due_date ? <p className="text-sm font-medium">{t("pp.nextDue", { date: formatDate(fees.next_due_date) })}</p> : null}
    </div>
  );
}
