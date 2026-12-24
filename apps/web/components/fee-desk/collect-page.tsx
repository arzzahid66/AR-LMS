import Link from "next/link";
import { CollectForm } from "@/components/fee-desk/collect-form";
import { FeeProblem, Line, rupees } from "@/components/fee-desk/bits";
import { NoAccess, PageHeader, RowLink } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { formatMonth } from "@/lib/format";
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
        {!s.can_collect ? <NoAccess /> : open.length > 0 ? <CollectForm key={s.student_id} studentId={s.student_id} balanceMinor={s.balance_minor} /> : null}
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
