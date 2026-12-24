import Link from "next/link";
import { Suspense } from "react";
import { FeeCheckNotice } from "@/components/fee-desk/check";
import { ClassPrint } from "@/components/fee-desk/class-print";
import { ChallanCard, FeeProblem, Line, rupees } from "@/components/fee-desk/bits";
import { NoAccess, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

export type OverviewParams = { period?: string; class_id?: string; status?: string; q?: string; page?: string; section_id?: string };
const STATUSES = ["unpaid", "partial", "paid", "void"] as const;

/** API mode: today's collection, the fee tasks and the challan list. */
export async function ApiFeesPage({ params }: { params: OverviewParams }) {
  const t = getT();
  const me = await settingsUser("/admin/fees");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  const period = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.period ?? "") ? params.period : undefined;
  const classId = UUID_RE.test(params.class_id ?? "") ? params.class_id : undefined;
  // Set by a row of the month summary; choosing filters again drops it.
  const sectionId = UUID_RE.test(params.section_id ?? "") ? params.section_id : undefined;
  const status = STATUSES.find((s) => s === params.status);
  const overdue = params.status === "overdue" ? true : undefined;
  const q = params.q?.trim().slice(0, 100) || undefined;
  const page = Math.min(Math.max(Math.trunc(Number(params.page)) || 1, 1), 10000);
  const get = { cache: "no-store" as const, signal: signal() };
  const [today, list, classes, sections] = await Promise.all([
    scall((c) => c.GET("/api/v1/fees/collections/today", get)),
    scall((c) => c.GET("/api/v1/fees/challans", { ...get, params: { query: { period, class_id: classId, section_id: sectionId, status, overdue, q, page } } })),
    scall((c) => c.GET("/api/v1/fees/structures", get)),
    // From the students module; without it a whole class is printed.
    scall((c) => c.GET("/api/v1/students/sections", get)),
  ]);
  if (today.kind !== "ok") return <FeeProblem result={today} />;
  if (list.kind !== "ok") return <FeeProblem result={list} />;
  const manage = can(me.permissions, "fees.manage");
  // Approvers see how many requests wait for them.
  const waiting = can(me.permissions, "fees.approve")
    ? await scall((c) => c.GET("/api/v1/fees/discounts", { ...get, params: { query: { status: "pending", page_size: 1 } } }))
    : null;
  const { items, total, page_size } = list.data;
  const pages = Math.max(Math.ceil(total / page_size), 1);
  const filtered = Boolean(period || classId || sectionId || status || overdue || q);
  const pageHref = (n: number) => {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries({ period, class_id: classId, section_id: sectionId, status: overdue ? "overdue" : status, q, page: String(n) })) if (v) query.set(k, v);
    return `/admin/fees?${query}`;
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("nav.fees")} />
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {manage ? (
          <>
            <Link href="/admin/fees/collect" className={buttonVariants()}>
              {t("fees.collect")}
            </Link>
            <Link href="/admin/fees/generate" className={buttonVariants({ variant: "outline" })}>
              {t("fees.generate")}
            </Link>
          </>
        ) : null}
        <Link href="/admin/fees/defaulters" className={buttonVariants({ variant: "outline" })}>
          {t("fd.defaulters.title")}
        </Link>
        <Link href="/admin/fees/setup" className={buttonVariants({ variant: "outline" })}>
          {t("fd.setup.title")}
        </Link>
        <Link href="/admin/fees/reports" className={buttonVariants({ variant: "outline" })}>
          {t("rep.title")}
        </Link>
        <Link href="/admin/fees/discounts" className={buttonVariants({ variant: "outline" })}>
          {waiting?.kind === "ok" && waiting.data.pending_count > 0 ? t("fd.disc.linkCount", { count: String(waiting.data.pending_count) }) : t("fd.disc.title")}
        </Link>
      </div>
      {/* Below the buttons: it arrives late on a slow line and must not move what the thumb is aiming at. */}
      <Suspense fallback={null}>
        <FeeCheckNotice line />
      </Suspense>

      <Card className="flex flex-col gap-1">
        <CardTitle>{t("fd.today.title", { date: formatDate(today.data.date) })}</CardTitle>
        <dl className="flex flex-col gap-1" data-testid="today">
          <Line label={t("fd.method.cash")} value={formatRupees(today.data.cash_minor)} />
          <Line label={t("fd.method.bank")} value={formatRupees(today.data.bank_minor)} />
          <Line label={t("fees.total")} value={formatRupees(today.data.total_minor)} strong />
        </dl>
        <CardDescription>
          {t("fd.today.counts", { payments: String(today.data.payment_count), reversals: String(today.data.reversal_count) })}
        </CardDescription>
      </Card>

      <h2 className="text-lg font-semibold">{t("fd.challans.title")}</h2>
      <form key={pageHref(1)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fees.month")}
          <input type="month" name="period" defaultValue={period} className={fieldClass} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fees.class")}
          <select name="class_id" defaultValue={classId} className={fieldClass}>
            <option value="">{t("common.all")}</option>
            {classes.kind === "ok"
              ? classes.data.map((c) => (
                  <option key={c.class_id} value={c.class_id}>
                    {c.class_name}
                  </option>
                ))
              : null}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fees.status")}
          <select name="status" defaultValue={overdue ? "overdue" : status} className={fieldClass}>
            <option value="">{t("common.all")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`fd.status.${s}`)}
              </option>
            ))}
            <option value="overdue">{t("fd.overdue")}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("fd.challans.search")}
          <input type="search" name="q" defaultValue={q} maxLength={100} className={fieldClass} />
        </label>
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          {t("rc.show")}
        </button>
      </form>
      <p className="text-sm text-muted-foreground">
        {t("fees.count", { count: String(total) })} ·{" "}
        {t("fees.totalPaidBalance", {
          total: rupees(list.data.total_minor),
          paid: rupees(list.data.paid_minor),
          balance: rupees(list.data.balance_minor),
        })}
      </p>
      {classes.kind === "ok" && classes.data.length > 0 ? (
        <ClassPrint
          key={`${classId} ${sectionId} ${period}`}
          classes={classes.data.map((c) => ({
            id: c.class_id,
            name: c.class_name,
            sections: sections.kind === "ok" ? sections.data.filter((s) => s.class_id === c.class_id).map((s) => ({ id: s.id, name: s.name })) : [],
          }))}
          classId={classId}
          sectionId={sectionId}
          period={period ?? today.data.date.slice(0, 7)}
        />
      ) : null}
      {sectionId ? (
        <Link href={`/admin/fees?${new URLSearchParams({ ...(period ? { period } : {}), ...(classId ? { class_id: classId } : {}) })}`} className={buttonVariants({ variant: "outline" })}>
          {t("rep.wholeClass")}
        </Link>
      ) : null}
      {items.length === 0 ? (
        <Card className="flex flex-col items-start gap-3">
          <CardDescription>{filtered ? t("fees.empty") : t("fd.challans.none")}</CardDescription>
          {filtered ? (
            <Link href="/admin/fees" className={buttonVariants({ variant: "outline" })}>
              {t("common.clearFilters")}
            </Link>
          ) : null}
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((c) => (
            <li key={c.id}>
              <ChallanCard challan={c} showStudent />
            </li>
          ))}
        </ul>
      )}
      {pages > 1 ? (
        <nav className="flex items-center justify-between gap-2 text-sm">
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className={buttonVariants({ variant: "outline" })}>
              {t("acd.students.prev")}
            </Link>
          ) : (
            <span />
          )}
          <span>{t("acd.students.page", { page: String(page), pages: String(pages) })}</span>
          {page < pages ? (
            <Link href={pageHref(page + 1)} className={buttonVariants({ variant: "outline" })}>
              {t("acd.students.next")}
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </div>
  );
}
