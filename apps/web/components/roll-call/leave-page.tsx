import Link from "next/link";
import { LeaveList } from "@/components/roll-call/leave-list";
import { LoadProblem, NoAccess, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { LEAVE_STATUSES, statusParam } from "@/lib/leave/rules";
import { pageCount, pageParam } from "@/lib/parent/views";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 20;

/** Leave requests of the classes this user may see (`base` = their attendance page). */
export async function ApiLeavePage({ base, status, page }: { base: "/admin/attendance" | "/teacher"; status?: string; page?: string }) {
  const t = getT();
  const path = base === "/teacher" ? "/teacher/attendance/leave" : "/admin/attendance/leave";
  const me = await requireUser(path);
  if (!can(me.permissions, "attendance.view")) return <NoAccess />;
  const filter = statusParam(status);
  const number = pageParam(page);
  const result = await scall((c) =>
    c.GET("/api/v1/attendance/leave-requests", {
      params: { query: { status: filter, page: number, page_size: PAGE_SIZE } },
      cache: "no-store",
      signal: signal(),
    }),
  );
  const header = <PageHeader title={t("lv.school.title")} back={{ href: base, label: t("rc.backDay") }} />;
  if (result.kind !== "ok") {
    return (
      <>
        {header}
        <LoadProblem result={result} />
      </>
    );
  }
  const { items, total, page_size, waiting, today } = result.data;
  const pages = pageCount(total, page_size);
  const to = (next: { status?: string; page?: number }) => {
    const q = new URLSearchParams();
    if (next.status) q.set("status", next.status);
    if (next.page && next.page > 1) q.set("page", String(next.page));
    return q.size ? `${path}?${q}` : path;
  };

  return (
    <div className="flex max-w-2xl flex-col gap-3 [overflow-wrap:anywhere]">
      {header}
      <p className="text-sm font-medium" data-testid="leave-waiting">
        {waiting > 0 ? t("lv.school.waiting", { count: String(waiting) }) : t("lv.school.noneWaiting")}
      </p>
      <nav aria-label={t("lv.school.filter")} className="flex flex-wrap gap-2">
        {[undefined, ...LEAVE_STATUSES].map((s) => (
          <Link
            key={s ?? "all"}
            href={to({ status: s })}
            aria-current={s === filter ? "true" : undefined}
            className={cn(buttonVariants({ variant: s === filter ? "default" : "outline" }), "rounded-full")}
          >
            {s ? t(`lv.status.${s}`) : t("lv.school.all")}
          </Link>
        ))}
      </nav>
      {/* key: a message about one filter or page does not follow to another */}
      <LeaveList key={`${filter ?? "all"}-${number}`} items={items} today={today} canManage={can(me.permissions, "attendance.manage")} />
      {pages > 1 || number > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          {number > 1 ? (
            <Link href={to({ status: filter, page: Math.min(number - 1, pages) })} className={buttonVariants({ variant: "outline" })}>
              {t("lv.school.prev")}
            </Link>
          ) : null}
          <span>{t("pp.pageOf", { page: String(number), pages: String(pages) })}</span>
          {number < pages ? (
            <Link href={to({ status: filter, page: number + 1 })} className={buttonVariants({ variant: "outline" })}>
              {t("lv.school.next")}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
