import Link from "next/link";
import type { components } from "@fss/api-client";
import { LoadProblem, Pill } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { feeErrorKey } from "@/lib/fee-desk/errors";
import { formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { rupees } from "@/components/fee-desk/line";
import type { SResult } from "@/lib/school/api";

export { Line, rupees } from "@/components/fee-desk/line";

type ChallanRow = components["schemas"]["ChallanRow"];

/** Status and overdue exactly as the API says. */
export function ChallanPills({ status, overdue, total_minor }: Pick<ChallanRow, "status" | "overdue" | "total_minor">) {
  const t = getT();
  return (
    <span className="flex shrink-0 flex-wrap gap-1">
      <Pill tone={status === "paid" ? "good" : status === "partial" ? "warn" : "muted"}>{status === "paid" && total_minor === 0 ? t("fd.status.nothing") : t(`fd.status.${status}`)}</Pill>
      {overdue ? <Pill tone="warn">{t("fd.overdue")}</Pill> : null}
    </span>
  );
}

export function ChallanCard({ challan, showStudent }: { challan: ChallanRow; showStudent?: boolean }) {
  const t = getT();
  return (
    <Link href={`/admin/fees/challans/${challan.id}`} className="flex flex-col gap-1 rounded-xl border bg-card p-3 shadow-sm hover:bg-muted">
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 break-words font-semibold">{showStudent ? challan.student_name : formatMonth(challan.period)}</span>
        <ChallanPills status={challan.status} overdue={challan.overdue} total_minor={challan.total_minor} />
      </span>
      <span className="break-words text-xs text-muted-foreground">
        {challan.challan_no}
        {showStudent ? ` · ${challan.admission_no} · ${challan.class_name} - ${challan.section_name} · ${formatMonth(challan.period)}` : ""}
      </span>
      <span className="text-sm tabular-nums">
        {t("fees.totalPaidBalance", {
          total: rupees(challan.total_minor),
          paid: rupees(challan.paid_minor),
          balance: rupees(challan.balance_minor),
        })}
      </span>
    </Link>
  );
}

/** A page whose data call was refused: the fees reason in plain words, else the shared load states. */
export function FeeProblem({ result }: { result: Exclude<SResult<unknown>, { kind: "ok" }> }) {
  const t = getT();
  const key = result.kind === "invalid" ? feeErrorKey(result.detail) : null;
  if (!key) return <LoadProblem result={result} />;
  return (
    <Card role="alert" className="flex flex-col items-start gap-3">
      <CardDescription>{t(key)}</CardDescription>
      <Link href="/admin/fees" className={buttonVariants({ variant: "outline" })}>
        {t("fd.backFees")}
      </Link>
    </Card>
  );
}
