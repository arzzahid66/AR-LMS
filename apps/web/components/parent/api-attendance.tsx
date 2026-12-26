import Link from "next/link";
import { redirect } from "next/navigation";
import { ChildSwitch, childName, loadChild } from "@/components/parent/api-shared";
import { MARKS, MARK_TONE } from "@/components/parent/attendance-tones";
import { LinkPending } from "@/components/parent/link-pending";
import { LoadProblem, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDate, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { leaveEnabled } from "@/lib/leave/flags";
import { getMonth, type Child } from "@/lib/parent/data";
import { monthGrid, shiftMonth } from "@/lib/parent/views";
import { getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export async function ApiParentAttendancePage({ childId, month }: { childId: string | undefined; month: string | undefined }) {
  const t = getT();
  const { stop, child, items } = await loadChild("/parent/attendance", childId);
  if (!child) return stop;
  const leave = leaveEnabled(await getCurrentTenant());
  return (
    <div className="flex max-w-md flex-col gap-4 [overflow-wrap:anywhere]">
      <PageHeader title={t("pp.att.title")} />
      <ChildSwitch items={items} current={child.id} path="/parent/attendance" />
      <p className="text-base font-semibold">
        <bdi>{childName(child)}</bdi>
      </p>
      {leave ? (
        <Link href={`/parent/attendance/leave?child=${child.id}`} className={buttonVariants({ variant: "outline" })}>
          {t("lv.open")}
        </Link>
      ) : null}
      <Month child={child} month={month} />
    </div>
  );
}

async function Month({ child, month }: { child: Child; month: string | undefined }) {
  const t = getT();
  const result = await getMonth(child.id, month);
  if (result.kind === "invalid") {
    // A month outside this school year (an old link): go to the latest one. Without one: no school year.
    if (month) redirect(`/parent/attendance?child=${child.id}`);
    return <Card>{t("pp.att.noSession")}</Card>;
  }
  if (result.kind !== "ok") return <LoadProblem result={result} />;
  const data = result.data;
  const { lead, dates } = monthGrid(data.month);
  const marked = Object.keys(data.days).length > 0;
  const step = (to: string, label: string, arrow: string) => {
    const off = to < data.first_month || to > data.last_month;
    const cls = cn(buttonVariants({ variant: "outline" }), "min-w-11 text-lg");
    const icon = (
      <span aria-hidden="true" className="rtl:rotate-180">
        {arrow}
      </span>
    );
    return off ? (
      <span aria-hidden="true" className={cn(cls, "opacity-40")}>
        {icon}
      </span>
    ) : (
      <Link href={`/parent/attendance?child=${child.id}&month=${to}`} aria-label={label} className={cn(cls, "relative")}>
        {icon}
        <LinkPending />
      </Link>
    );
  };

  return (
    <Card className="flex flex-col gap-3 p-3">
      <div className="flex items-center justify-between gap-2">
        {step(shiftMonth(data.month, -1), t("parent.prevMonth"), "‹")}
        <h2 className="font-semibold">{formatMonth(data.month)}</h2>
        {step(shiftMonth(data.month, 1), t("parent.nextMonth"), "›")}
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-xs" data-testid="calendar">
        {WEEKDAYS.map((d) => (
          <div key={d} className="py-1 font-medium text-muted-foreground">
            {t(`cal.${d}`)}
          </div>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <div key={`lead-${i}`} />
        ))}
        {dates.map((date, i) => {
          const status = data.days[date];
          return (
            <div
              key={date}
              data-date={date}
              role="img"
              aria-current={date === data.today ? "date" : undefined}
              aria-label={`${formatDate(date)}: ${status ? t(`rc.status.${status}`) : date > data.today ? t("parent.dayFuture") : t("parent.dayNone")}`}
              className={cn(
                "flex aspect-square flex-col items-center justify-center rounded-md",
                status ? MARK_TONE[status] : "text-muted-foreground",
                date === data.today && "ring-2 ring-foreground",
              )}
            >
              <span aria-hidden="true" className="text-sm font-medium">
                {i + 1}
              </span>
              {status ? (
                <span aria-hidden="true" className="text-xs font-semibold leading-none">
                  {t(`rc.short.${status}`)}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>

      {marked ? null : <p className="text-sm font-medium">{t("pp.att.noMarks")}</p>}
      {child.class_name === null ? <p className="text-sm text-muted-foreground">{t("pp.att.noClass", { name: childName(child) })}</p> : null}

      <h3 className="text-sm font-semibold">{t("pp.att.totals")}</h3>
      <ul className="flex flex-wrap gap-2 text-sm" data-testid="totals">
        {MARKS.map((s) => (
          <li key={s} className={cn("rounded-full px-2.5 py-1", MARK_TONE[s])}>
            {t(`rc.short.${s}`)} {t(`rc.status.${s}`)}: {data.totals[s] ?? 0}
          </li>
        ))}
      </ul>
    </Card>
  );
}
