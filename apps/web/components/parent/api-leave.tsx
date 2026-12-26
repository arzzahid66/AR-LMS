import Link from "next/link";
import { ChildSwitch, childName, loadChild } from "@/components/parent/api-shared";
import { LeaveForm, Withdraw } from "@/components/parent/leave-forms";
import { LEAVE_TONE, leaveDays } from "@/components/roll-call/leave-bits";
import { LoadProblem, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { getLeave } from "@/lib/parent/data";
import { pageCount } from "@/lib/parent/views";
import { cn } from "@/lib/utils";

export async function ApiParentLeavePage({ childId, page }: { childId: string | undefined; page: number }) {
  const t = getT();
  const { stop, child, items } = await loadChild("/parent/attendance/leave", childId);
  if (!child) return stop;
  const result = await getLeave(child.id, page);
  const header = (
    <>
      <PageHeader title={t("lv.title")} back={{ href: `/parent/attendance?child=${child.id}`, label: t("lv.back") }} />
      <ChildSwitch items={items} current={child.id} path="/parent/attendance/leave" />
      <p className="text-base font-semibold">
        <bdi>{childName(child)}</bdi>
      </p>
    </>
  );
  const shell = "flex max-w-md flex-col gap-4 [overflow-wrap:anywhere]";
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={result} />
      </div>
    );
  }
  const data = result.data;
  const pages = pageCount(data.total, data.page_size);
  const to = (next: number) => `/parent/attendance/leave?${new URLSearchParams({ child: child.id, page: String(next) })}`;

  return (
    <div className={shell}>
      {header}
      {data.can_request && data.earliest && data.latest ? (
        // key: a fresh form per child
        <LeaveForm key={child.id} studentId={child.id} earliest={data.earliest} latest={data.latest} maxDays={data.max_days} />
      ) : (
        <Card>
          <CardDescription>{t("lv.err.cannot")}</CardDescription>
        </Card>
      )}

      <h2 className="text-lg font-semibold">{t("lv.requests")}</h2>
      {data.items.length === 0 ? (
        <Card>
          <CardDescription>{t("lv.none")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {data.items.map((r) => (
            <li key={r.id}>
              <Card className="flex flex-col gap-2" data-testid="leave-item">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <CardTitle className="text-base">{leaveDays(t, r)}</CardTitle>
                  <span className={cn("rounded-full px-2.5 py-1 text-sm font-semibold", LEAVE_TONE[r.status])}>{t(`lv.status.${r.status}`)}</span>
                </div>
                <p className="whitespace-pre-wrap text-sm">
                  <bdi>{r.reason}</bdi>
                </p>
                {r.note ? (
                  <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-sm">
                    <span className="font-semibold">{t("lv.note")}: </span>
                    <bdi>{r.note}</bdi>
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  {t("lv.askedOn", { date: formatDateTime(r.asked_at) })}
                  {r.decided_at ? ` · ${t("lv.answeredOn", { date: formatDateTime(r.decided_at) })}` : ""}
                </p>
                {/* Always mounted, so a refusal stays visible after the list refreshes. */}
                <Withdraw studentId={child.id} requestId={r.id} allowed={r.can_withdraw} approved={r.status === "approved"} />
              </Card>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          {page > 1 ? (
            <Link href={to(page - 1)} className={buttonVariants({ variant: "outline" })}>
              {t("pp.newer")}
            </Link>
          ) : null}
          <span>{t("pp.pageOf", { page: String(page), pages: String(pages) })}</span>
          {page < pages ? (
            <Link href={to(page + 1)} className={buttonVariants({ variant: "outline" })}>
              {t("pp.older")}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
