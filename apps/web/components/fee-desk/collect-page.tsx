import Link from "next/link";
import { CollectForm } from "@/components/fee-desk/collect-form";
import { FeeProblem, Line, rupees } from "@/components/fee-desk/bits";
import { NoAccess, PageHeader, Pill, RowLink } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { sessionOwner } from "@/lib/auth/api";
import { formatDateTime, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

/** Counter collection: find a student, see the open challans, take money. */
export async function ApiCollectPage({ q, studentId }: { q?: string; studentId?: string }) {
  const t = getT();
  const me = await settingsUser("/admin/fees/collect");
  if (!can(me.permissions, "fees.manage")) return <NoAccess />;
  const header = <PageHeader title={t("fees.collect")} back={{ href: "/admin/fees", label: t("fd.backFees") }} />;
  const get = { cache: "no-store" as const, signal: signal() };

  if (studentId && UUID_RE.test(studentId)) {
    const r = await scall((c) => c.GET("/api/v1/fees/students/{student_id}", { ...get, params: { path: { student_id: studentId } } }));
    if (r.kind !== "ok") return <FeeProblem result={r} />;
    const s = r.data;
    // Oldest month first, the order the API pays them in.
    const open = s.challans.filter((c) => c.balance_minor > 0).sort((a, b) => a.period.localeCompare(b.period));
    // Money taken today, without reversal entries: what a cashier must see before taking it again.
    const today = s.payments.filter((p) => p.received_today && !p.reverses_payment_id);
    const owner = await sessionOwner(me.id);
    return (
      <div className="flex max-w-2xl flex-col gap-4">
        {header}
        <Card className="flex flex-col gap-2">
          <p className="break-words font-semibold">{s.name}</p>
          <CardDescription>
            {s.admission_no}
            {s.class_name ? ` · ${s.class_name} - ${s.section_name}` : ""}
          </CardDescription>
          {open.length > 0 ? (
            <>
              <dl className="flex flex-col gap-1">
                {open.map((c) => (
                  <Line
                    key={c.id}
                    label={`${formatMonth(c.period)} (${c.challan_no})${c.overdue ? ` · ${t("fd.overdue")}` : ""}`}
                    value={formatRupees(c.balance_minor)}
                  />
                ))}
                <Line label={t("fd.student.balance")} value={formatRupees(s.balance_minor)} strong />
              </dl>
              <CardDescription>{t("fd.collect.oldest")}</CardDescription>
            </>
          ) : (
            <CardDescription>{t("fd.collect.nothing")}</CardDescription>
          )}
        </Card>
        {/* Always mounted (it hides itself when nothing is due), so its messages survive the page refresh. */}
        {!s.can_collect ? (
          <NoAccess />
        ) : (
          <CollectForm
            key={s.student_id}
            owner={owner}
            studentId={s.student_id}
            balanceMinor={s.balance_minor}
            today={today.map((p) => ({ id: p.id, receipt_no: p.receipt_no, amount_minor: p.amount_minor, received_by_name: p.received_by_name, reversed: p.reversed_by_payment_id !== null }))}
          />
        )}
        {/* Always shown: a cashier with an unanswered payment is told to look here first. */}
        <section aria-labelledby="paid-today" className="flex flex-col gap-2">
          <h2 id="paid-today" className="text-lg font-semibold">
            {t("fd.collect.today")}
          </h2>
          {today.length === 0 ? <p className="text-sm text-muted-foreground">{t("fd.collect.noneToday")}</p> : null}
          <ul className="flex flex-col gap-2">
            {today.map((p) => (
              <li key={p.id}>
                <RowLink href={`/admin/fees/receipts/${p.id}`}>
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">{p.receipt_no}</span>
                    <span className="tabular-nums">{formatRupees(p.amount_minor)}</span>
                  </span>
                  <span className="break-words text-xs text-muted-foreground">
                    {formatDateTime(p.received_at)} · {t(`fd.method.${p.method}`)} · {p.received_by_name}
                  </span>
                  {p.reversed_by_receipt_no ? (
                    <span>
                      <Pill tone="warn">{t("fees.reversedBy", { receipt: p.reversed_by_receipt_no })}</Pill>
                    </span>
                  ) : null}
                </RowLink>
              </li>
            ))}
          </ul>
        </section>
        <Link href="/admin/fees/collect" className={buttonVariants({ variant: "outline" })}>
          {t("collect.findAnother")}
        </Link>
      </div>
    );
  }

  const query = q?.trim().slice(0, 100);
  const found = query ? await scall((c) => c.GET("/api/v1/fees/students", { ...get, params: { query: { q: query } } })) : null;
  if (found && found.kind !== "ok") return <FeeProblem result={found} />;
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {header}
      <form key={query} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium">
          {t("fd.collect.find")}
          <input type="search" name="q" defaultValue={query} required maxLength={100} className={fieldClass} />
        </label>
        <button type="submit" className={buttonVariants()}>
          {t("acd.students.searchBtn")}
        </button>
      </form>
      {found === null ? null : found.data.length === 0 ? (
        <Card>
          <CardDescription>{t("acd.students.noMatch")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {found.data[0]?.more_matches ? (
            <li role="status" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
              {t("fd.collect.moreMatches", { count: String(found.data.length) })}
            </li>
          ) : null}
          {found.data.map((s) => (
            <li key={s.student_id}>
              <RowLink href={`/admin/fees/collect?student=${s.student_id}`}>
                <span className="break-words font-semibold">{s.name}</span>
                <span className="text-xs text-muted-foreground">
                  {s.admission_no}
                  {s.class_name ? ` · ${s.class_name} - ${s.section_name}` : ""}
                </span>
                <span className="text-sm tabular-nums">{t("fees.stillDue", { amount: rupees(s.balance_minor) })}</span>
              </RowLink>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
