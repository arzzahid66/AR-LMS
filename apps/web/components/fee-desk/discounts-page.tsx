import Link from "next/link";
import { FeeProblem } from "@/components/fee-desk/bits";
import { DiscountCard } from "@/components/fee-desk/discount-card";
import { DiscountLimitForm } from "@/components/fee-desk/discount-limit-form";
import { NoAccess, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { cn } from "@/lib/utils";

export type DiscountParams = { tab?: string; page?: string; student?: string; done?: string };
const TABS = ["pending", "active", "all"] as const;
const DONE = ["approve", "reject", "end"] as const;

export async function ApiDiscountsPage({ params }: { params: DiscountParams }) {
  const t = getT();
  const me = await settingsUser("/admin/fees/discounts");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  const student = UUID_RE.test(params.student ?? "") ? params.student : undefined;
  const tab = TABS.find((x) => x === params.tab) ?? (student ? "all" : "pending");
  const done = DONE.find((x) => x === params.done);
  const page = Math.min(Math.max(Math.trunc(Number(params.page)) || 1, 1), 10000);
  const status = tab === "pending" ? ("pending" as const) : tab === "active" ? ("approved" as const) : undefined;
  const get = { cache: "no-store" as const, signal: signal() };
  const [list, settings] = await Promise.all([
    scall((c) => c.GET("/api/v1/fees/discounts", { ...get, params: { query: { status, student_id: student, page } } })),
    scall((c) => c.GET("/api/v1/fees/discount-settings", get)),
  ]);
  if (list.kind !== "ok") return <FeeProblem result={list} />;
  if (settings.kind !== "ok") return <FeeProblem result={settings} />;
  const { items, total, page_size, pending_count } = list.data;
  const canApprove = can(me.permissions, "fees.approve");
  const pages = Math.max(Math.ceil(total / page_size), 1);
  const href = (to: (typeof TABS)[number], n = 1) => `/admin/fees/discounts?tab=${to}${student ? `&student=${student}` : ""}${n > 1 ? `&page=${n}` : ""}`;

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={t("fd.disc.title")} description={t("fd.disc.desc")} back={{ href: "/admin/fees", label: t("fd.backFees") }} />
      {done ? (
        <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm font-medium">
          {t(`fd.disc.done.${done}`)}
        </p>
      ) : null}
      {student ? (
        <Link href={`/admin/fees/discounts?tab=${tab}`} className={buttonVariants({ variant: "outline" })}>
          {t("fd.disc.allStudents")}
        </Link>
      ) : null}
      <nav aria-label={t("fd.disc.title")} className="grid grid-cols-3 gap-1">
        {TABS.map((x) => (
          <Link
            key={x}
            href={href(x)}
            aria-current={x === tab ? "page" : undefined}
            className={cn(buttonVariants({ variant: x === tab ? "default" : "outline" }), "h-auto min-h-11 whitespace-normal px-2 py-1 text-center leading-tight")}
          >
            {x === "pending" && canApprove ? t("fd.disc.tab.pendingCount", { count: String(pending_count) }) : t(`fd.disc.tab.${x}`)}
          </Link>
        ))}
      </nav>
      {items.length === 0 ? (
        <Card>
          <CardDescription>{t(`fd.disc.empty.${tab}`)}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((d) => (
            <li key={d.id}>
              <DiscountCard d={d} showStudent canApprove={canApprove} list={{ tab, student }} />
            </li>
          ))}
        </ul>
      )}
      {pages > 1 ? (
        <nav className="flex items-center justify-between gap-2 text-sm">
          {page > 1 ? (
            <Link href={href(tab, page - 1)} className={buttonVariants({ variant: "outline" })}>
              {t("acd.students.prev")}
            </Link>
          ) : (
            <span />
          )}
          <span>{t("acd.students.page", { page: String(page), pages: String(pages) })}</span>
          {page < pages ? (
            <Link href={href(tab, page + 1)} className={buttonVariants({ variant: "outline" })}>
              {t("acd.students.next")}
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}

      <Card className="flex flex-col gap-2">
        <CardTitle>{t("fd.disc.limitTitle")}</CardTitle>
        <CardDescription>
          {settings.data.limit_pct === 0 ? t("fd.disc.limitZero") : t("fd.disc.limitNow", { limit: String(settings.data.limit_pct) })}
        </CardDescription>
        {settings.data.can_edit ? <DiscountLimitForm limit={settings.data.limit_pct} /> : null}
      </Card>
    </div>
  );
}
