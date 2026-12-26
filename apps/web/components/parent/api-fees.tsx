import Link from "next/link";
import { notFound } from "next/navigation";
import { DueSummary } from "@/components/parent/api-parent-home";
import { ChildSwitch, PartFailed, childName, loadChild } from "@/components/parent/api-shared";
import { LinkPending } from "@/components/parent/link-pending";
import { ParentPdfButton } from "@/components/parent/parent-pdf-button";
import { LoadProblem, PageHeader, Pill, RowLink } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { formatDate, formatDateTime, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { getChallan, getChallans, getChildren, getFees, getPayments, parentUser, type Challan, type Payment } from "@/lib/parent/data";
import { isUuid, pageCount } from "@/lib/parent/views";
import { cn } from "@/lib/utils";

export async function ApiParentFeesPage({ childId, page, paymentsPage }: { childId: string | undefined; page: number; paymentsPage: number }) {
  const t = getT();
  const { stop, child, items } = await loadChild("/parent/fees", childId);
  if (!child) return stop;
  const [fees, challans, payments] = await Promise.all([getFees(child.id), getChallans(child.id, page), getPayments(child.id, paymentsPage)]);
  const href = (p: number, pp: number, hash: string) => `/parent/fees?child=${child.id}&page=${p}&ppage=${pp}#${hash}`;
  return (
    <div className="flex max-w-md flex-col gap-4 [overflow-wrap:anywhere]">
      <PageHeader title={t("pp.fees.title")} />
      <ChildSwitch items={items} current={child.id} path="/parent/fees" />
      <p className="text-base font-semibold">
        <bdi>{childName(child)}</bdi>
      </p>
      <Card data-testid="fees-card">{fees.kind === "ok" ? <DueSummary fees={fees.data} /> : <PartFailed />}</Card>

      <section id="challans" className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("pp.challans")}</h2>
        {challans.kind !== "ok" ? (
          <PartFailed />
        ) : challans.data.total === 0 ? (
          <p className="text-sm text-muted-foreground">{t("pp.noChallans")}</p>
        ) : (
          <>
            {challans.data.items.map((c) => (
              <ChallanRow key={c.id} child={child.id} challan={c} />
            ))}
            <Pager page={page} pages={pageCount(challans.data.total, challans.data.page_size)} href={(p) => href(p, paymentsPage, "challans")} />
          </>
        )}
      </section>

      <section id="payments" className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("pp.payments")}</h2>
        {payments.kind !== "ok" ? (
          <PartFailed />
        ) : payments.data.total === 0 ? (
          <p className="text-sm text-muted-foreground">{t("pp.noPayments")}</p>
        ) : (
          <>
            <PaymentList items={payments.data.items} />
            <Pager page={paymentsPage} pages={pageCount(payments.data.total, payments.data.page_size)} href={(p) => href(page, p, "payments")} />
          </>
        )}
      </section>
    </div>
  );
}

function StatusPills({ challan }: { challan: Challan }) {
  const t = getT();
  return (
    <span className="flex flex-wrap gap-1">
      {challan.overdue ? <span className="inline-flex rounded-full bg-danger px-2 py-0.5 text-xs font-medium text-danger-foreground">{t("pp.status.overdue")}</span> : null}
      <Pill tone={challan.status === "paid" ? "good" : challan.status === "partial" ? "warn" : "muted"}>{t(`pp.status.${challan.status as "unpaid" | "partial" | "paid"}`)}</Pill>
    </span>
  );
}

function Amounts({ challan }: { challan: Challan }) {
  const t = getT();
  return (
    <dl className="flex flex-wrap gap-x-3 gap-y-2 text-sm">
      {(
        [
          ["pp.amount", challan.total_minor],
          ["pp.paid", challan.paid_minor],
          ["pp.balance", challan.balance_minor],
        ] as const
      ).map(([key, value]) => (
        <div key={key} className="flex-1">
          <dt className="text-xs text-muted-foreground">{t(key)}</dt>
          <dd className="whitespace-nowrap font-semibold">{formatRupees(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function ChallanRow({ child, challan }: { child: string; challan: Challan }) {
  const t = getT();
  return (
    <RowLink href={`/parent/fees/${challan.id}?child=${child}`}>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">{formatMonth(challan.period)}</span>
        <StatusPills challan={challan} />
      </span>
      <span className="text-sm text-muted-foreground">{t("pp.dueDate", { date: formatDate(challan.due_date) })}</span>
      <Amounts challan={challan} />
    </RowLink>
  );
}

/** A reversed payment is one row, struck through and said in words: it is not money received. */
function PaymentList({ items }: { items: Payment[] }) {
  const t = getT();
  return (
    <ul className="flex flex-col divide-y rounded-xl border bg-card">
      {items.map((p) => (
        <li key={p.receipt_no} className="flex flex-col gap-1 p-3" data-testid="payment" data-reversed={p.reversed}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium">{t("pp.receipt", { no: p.receipt_no })}</span>
            <span className={cn("font-semibold", p.reversed && "text-muted-foreground line-through")}>{formatRupees(p.amount_minor)}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {formatDateTime(p.received_at)} · {t(`pp.method.${p.method}`)}
          </p>
          {p.reversed ? (
            <p className="rounded-md bg-danger px-2 py-1 text-xs text-danger-foreground">
              <strong>{t("pp.reversed")}.</strong> {t("pp.reversedNote")}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Pager({ page, pages, href }: { page: number; pages: number; href: (p: number) => string }) {
  const t = getT();
  if (pages < 2 && page === 1) return null;
  const link = cn(buttonVariants({ variant: "outline" }), "relative");
  return (
    <nav className="flex items-center justify-between gap-2">
      {page > 1 ? (
        <Link href={href(Math.min(page - 1, pages))} className={link}>
          {t("pp.newer")}
          <LinkPending />
        </Link>
      ) : (
        <span />
      )}
      <span className="text-sm text-muted-foreground">{t("pp.pageOf", { page: String(page), pages: String(pages) })}</span>
      {page < pages ? (
        <Link href={href(page + 1)} className={link}>
          {t("pp.older")}
          <LinkPending />
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

function Line({ label, amount, strong }: { label: string; amount: number; strong?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 text-sm", strong && "text-base font-bold")}>
      <span className="min-w-0">{label}</span>
      <span className="shrink-0 font-semibold">{formatRupees(amount)}</span>
    </div>
  );
}

export async function ApiParentChallanPage({ challanId, childId }: { challanId: string; childId: string | undefined }) {
  const t = getT();
  await parentUser(`/parent/fees/${challanId}`);
  const children = await getChildren();
  if (children.kind === "forbidden") return null;
  if (children.kind !== "ok") return <LoadProblem result={children} />;
  // No fallback to another child here: a challan belongs to one.
  const child = children.data.find((c) => c.id === childId);
  if (!child || !isUuid(challanId)) notFound();
  const result = await getChallan(child.id, challanId);
  if (result.kind !== "ok") return <LoadProblem result={result} />;
  const c = result.data;
  return (
    <div className="flex max-w-md flex-col gap-4 [overflow-wrap:anywhere]">
      <PageHeader title={formatMonth(c.period)} description={t("pp.challanNo", { no: c.challan_no })} back={{ href: `/parent/fees?child=${child.id}`, label: t("pp.backFees") }} />
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-base font-semibold">
            <bdi>{childName(child)}</bdi>
          </p>
          <StatusPills challan={c} />
        </div>
        <p className="text-sm text-muted-foreground">
          {t("pp.issueDate", { date: formatDate(c.issue_date) })} · {t("pp.dueDate", { date: formatDate(c.due_date) })}
        </p>
        <Amounts challan={c} />
      </Card>

      <Card className="flex flex-col gap-2" data-testid="lines">
        <CardTitle>{t("pp.lines")}</CardTitle>
        {c.items.map((i, n) => (
          <Line key={n} label={i.is_discount ? `${i.description} (${t("pp.discount")})` : i.description} amount={i.amount_minor} />
        ))}
        <div className="border-t pt-2">
          <Line label={t("pp.monthTotal")} amount={c.total_minor} />
        </div>
        <Line label={t("pp.monthBalance")} amount={c.balance_minor} />
        {c.previous_balances.length > 0 ? (
          <>
            <p className="pt-2 text-sm font-semibold">{t("pp.previous")}</p>
            {c.previous_balances.map((p) => (
              <Link key={p.challan_id} href={`/parent/fees/${p.challan_id}?child=${child.id}`} className="flex min-h-11 items-center justify-between gap-3 text-sm underline">
                <span>{formatMonth(p.period)}</span>
                <span className="font-semibold">{formatRupees(p.balance_minor)}</span>
              </Link>
            ))}
          </>
        ) : null}
        <div className="border-t pt-2">
          <Line label={t("pp.payable")} amount={c.payable_minor} strong />
        </div>
      </Card>

      <ParentPdfButton child={child.id} challan={c.id} />

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("pp.paidInto")}</h2>
        {c.payments.length === 0 ? <p className="text-sm text-muted-foreground">{t("pp.noPayments")}</p> : <PaymentList items={c.payments} />}
      </section>
    </div>
  );
}
