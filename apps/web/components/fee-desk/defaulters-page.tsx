import Link from "next/link";
import { FeeProblem, rupees } from "@/components/fee-desk/bits";
import { NoAccess, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { formatDate, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

export async function ApiDefaultersPage({ classId }: { classId?: string }) {
  const t = getT();
  const me = await settingsUser("/admin/fees/defaulters");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  const class_id = UUID_RE.test(classId ?? "") ? classId : undefined;
  const get = { cache: "no-store" as const, signal: signal() };
  const [r, classes] = await Promise.all([
    scall((c) => c.GET("/api/v1/fees/defaulters", { ...get, params: { query: { class_id } } })),
    scall((c) => c.GET("/api/v1/fees/structures", get)),
  ]);
  if (r.kind !== "ok") return <FeeProblem result={r} />;

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={t("fd.defaulters.title")} description={t("fd.defaulters.desc")} back={{ href: "/admin/fees", label: t("fd.backFees") }} />
      {classes.kind === "ok" ? (
        <form key={class_id} className="flex items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium">
            {t("fees.class")}
            <select name="class_id" defaultValue={class_id} className={fieldClass}>
              <option value="">{t("common.all")}</option>
              {classes.data.map((c) => (
                <option key={c.class_id} value={c.class_id}>
                  {c.class_name}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className={buttonVariants({ variant: "outline" })}>
            {t("rc.show")}
          </button>
        </form>
      ) : null}
      <p className="text-sm font-medium" data-testid="defaulter-total">
        {t("fd.defaulters.total", { count: String(r.data.count), amount: rupees(r.data.total_overdue_minor) })}
      </p>
      {r.data.items.length === 0 ? (
        <Card>
          <CardDescription>{t("fd.defaulters.none")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {r.data.items.map((d) => (
            <li key={d.student_id} className="flex flex-col gap-1 rounded-xl border bg-card p-3">
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <Link href={`/admin/fees/students/${d.student_id}`} className="inline-flex min-h-11 min-w-0 items-center break-words font-semibold underline">
                  {d.name}
                </Link>
                <span className="font-semibold tabular-nums">{formatRupees(d.overdue_minor)}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {d.admission_no}
                {d.class_name ? ` · ${d.class_name} - ${d.section_name}` : ""}
              </p>
              <p className="text-sm">
                {t("fd.defaulters.months", { count: String(d.months), list: d.periods.map(formatMonth).join(", ") })}
              </p>
              <p className="text-xs text-muted-foreground">{t("fd.defaulters.since", { date: formatDate(d.oldest_due_date) })}</p>
              {d.guardian_name ? (
                <p className="text-sm">
                  {d.guardian_name}
                  {!d.guardian_phone ? null : d.guardian_phone.includes("*") ? (
                    ` · ${d.guardian_phone}`
                  ) : (
                    <>
                      {" · "}
                      <a href={`tel:${d.guardian_phone}`} className="inline-flex min-h-11 items-center underline">
                        {d.guardian_phone}
                      </a>
                    </>
                  )}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
