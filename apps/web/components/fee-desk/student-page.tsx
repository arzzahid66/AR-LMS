import Link from "next/link";
import { notFound } from "next/navigation";
import { ChallanCard, FeeProblem, Line } from "@/components/fee-desk/bits";
import { PdfButton } from "@/components/fee-desk/pdf-button";
import { StudentDiscounts } from "@/components/fee-desk/student-discounts";
import { NoAccess, PageHeader, Pill, RowLink } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

/** One student's fee history: challans, payments and reversals. */
export async function ApiStudentFeesPage({ studentId }: { studentId: string }) {
  const t = getT();
  const me = await settingsUser("/admin/fees");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  if (!UUID_RE.test(studentId)) notFound();
  const r = await scall((c) => c.GET("/api/v1/fees/students/{student_id}", { params: { path: { student_id: studentId } }, cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <FeeProblem result={r} />;
  const s = r.data;
  // With nothing unpaid here, a slip is only worth printing if there are brothers or sisters. Without the
  // student record (students.view) we cannot know, so the button stays.
  const record =
    s.balance_minor === 0 && can(me.permissions, "students.view")
      ? await scall((c) => c.GET("/api/v1/students/{student_id}", { params: { path: { student_id: studentId } }, cache: "no-store", signal: signal() }))
      : null;
  const familyNothing = record?.kind === "ok" && record.data.siblings.length === 0;
  const klass = s.class_name ? `${s.class_name} - ${s.section_name}` : t("acd.students.notEnrolled");

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={s.name} description={`${s.admission_no} · ${klass}`} back={{ href: "/admin/fees", label: t("fd.backFees") }} />
      <Card className="flex flex-col gap-1">
        <dl className="flex flex-col gap-1">
          <Line label={t("fd.student.balance")} value={formatRupees(s.balance_minor)} strong />
          <Line label={t("fd.student.overdue")} value={formatRupees(s.overdue_minor)} />
          <Line label={t("fd.earlier")} value={formatRupees(s.earlier_unpaid_minor)} />
        </dl>
        {s.guardian_name ? (
          <CardDescription>
            {t("acd.students.guardian")}: {s.guardian_name}
            {s.guardian_phone ? ` · ${s.guardian_phone}` : ""}
          </CardDescription>
        ) : null}
      </Card>
      {s.can_collect && can(me.permissions, "fees.manage") && s.balance_minor > 0 ? (
        <Link href={`/admin/fees/collect?student=${s.student_id}`} className={buttonVariants()}>
          {t("fees.collect")}
        </Link>
      ) : null}

      {familyNothing ? (
        <p className="rounded-md bg-muted px-3 py-2 text-sm">{t("pdf.familyNone")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          <PdfButton key={s.student_id} target={{ kind: "family", student_id: s.student_id }} label={t("pdf.family")} />
          <p className="text-sm text-muted-foreground">{t("pdf.familyHint")}</p>
        </div>
      )}

      <StudentDiscounts student={s} me={me} />

      <h2 className="text-lg font-semibold">{t("fd.challans.title")}</h2>
      {s.challans.length === 0 ? (
        <Card>
          <CardDescription>{t("fd.student.noChallans")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {s.challans.map((c) => (
            <li key={c.id}>
              <ChallanCard challan={c} />
            </li>
          ))}
        </ul>
      )}

      <h2 className="text-lg font-semibold">{t("fees.payments")}</h2>
      {s.payments.length === 0 ? (
        <Card>
          <CardDescription>{t("fees.noPayments")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {s.payments.map((p) => (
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
                {p.reverses_receipt_no ? (
                  <span className="break-words text-sm">{t("fees.reversalOf", { receipt: p.reverses_receipt_no, reason: p.reason ?? "" })}</span>
                ) : null}
              </RowLink>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
