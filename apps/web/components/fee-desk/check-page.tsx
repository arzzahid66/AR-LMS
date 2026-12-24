import Link from "next/link";
import { redirect } from "next/navigation";
import type { components } from "@fss/api-client";
import { rupees } from "@/components/fee-desk/bits";
import { getFeeCheck, LastChecked } from "@/components/fee-desk/check";
import { LoadProblem, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { COUNT_KINDS, feeCheckView, isKnownKind } from "@/lib/fee-desk/check";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";

type Finding = components["schemas"]["FeeCheckFinding"];

/** What the last finished nightly check found. Only for people who see the whole school's fees. */
export async function ApiFeeCheckPage({ page }: { page: number }) {
  const t = getT();
  await settingsUser("/admin/fees/check");
  const result = await getFeeCheck(page);
  const view = feeCheckView(result);
  if (view.kind === "hidden") redirect("/admin/fees"); // nothing to see here, and no error
  if (result.kind !== "ok") return result.kind === "forbidden" || result.kind === "not_found" ? null : <LoadProblem result={result} />;
  const { findings, page_size, last_completed: done } = result.data;
  // `total` is what is stored and can be listed; a very long list is cut, the true number is `mismatch_count`.
  const { total, truncated } = result.data;
  const count = done?.mismatch_count ?? 0;
  const pages = Math.max(Math.ceil(total / page_size), 1);

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={t("fchk.title")} description={t("fchk.intro")} back={{ href: "/admin/fees", label: t("fd.backFees") }} />
      <LastChecked view={view} />
      {/* What to do about a failed or old check: a phone's banner leaves this to here. */}
      {view.kind === "checked" && done && (view.banner === "failed" || view.banner === "stale") ? <p className="text-sm">{t(`fchk.banner.${view.banner}Next`)}</p> : null}
      {view.kind === "checked" && view.state === "failed" && view.banner === "mismatch" ? <p className="text-sm">{t("fchk.banner.failedNext")}</p> : null}
      {count > 0 ? (
        <>
          <Card className="flex flex-col gap-1 text-sm">
            <p className="font-semibold">{t("fchk.found", { count: String(count) })}</p>
            <p>{t("fchk.nothingChanged")}</p>
            <p>{t("fchk.next")}</p>
          </Card>
          {truncated ? <p className="text-sm font-medium">{t("fchk.showingFirst", { listed: String(total), count: String(count) })}</p> : null}
          <ul className="flex flex-col gap-2">
            {findings.map((f, i) => (
              <li key={`${f.kind}-${f.challan_id ?? f.payment_id}-${i}`}>
                <FindingCard finding={f} />
              </li>
            ))}
          </ul>
        </>
      ) : done ? (
        <Card>
          <CardDescription>
            {view.kind === "checked" && view.state === "ok"
              ? t("fchk.clean", { challans: String(done.challans_checked), payments: String(done.payments_checked) })
              : t("fchk.cleanOld")}
          </CardDescription>
        </Card>
      ) : (
        <Card>
          <CardDescription>{t("fchk.banner.staleNext")}</CardDescription>
        </Card>
      )}
      {pages > 1 ? (
        <nav className="flex items-center justify-between gap-2 text-sm">
          {page > 1 ? (
            <Link href={`/admin/fees/check?page=${page - 1}`} className={buttonVariants({ variant: "outline" })}>
              {t("acd.students.prev")}
            </Link>
          ) : (
            <span />
          )}
          <span>{t("acd.students.page", { page: String(page), pages: String(pages) })}</span>
          {page < pages ? (
            <Link href={`/admin/fees/check?page=${page + 1}`} className={buttonVariants({ variant: "outline" })}>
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

function FindingCard({ finding: f }: { finding: Finding }) {
  const t = getT();
  // A discount and a reversal are stored as negative amounts; the sentences speak of their size.
  const signed = f.kind !== "discount_line" && f.kind !== "reversal_mirror";
  const money = (minor: number) => rupees(signed ? minor : Math.abs(minor));
  const value = COUNT_KINDS.includes(f.kind) ? String : money;
  // An unknown kind gets no numbers: we cannot tell whether they are money or counts.
  const kind = isKnownKind(f.kind) ? f.kind : null;
  // A reversal whose original payment is gone has nothing to be compared with.
  const textKey = kind === "reversal_mirror" && f.expected === 0 ? "fchk.kind.reversal_mirror.gone" : kind ? (`fchk.kind.${kind}.text` as const) : "fchk.kind.other.text";
  return (
    <Card className="flex flex-col gap-1 p-3 text-sm md:p-4">
      <p className="font-semibold">{kind ? t(`fchk.kind.${kind}.title`) : t("fchk.kind.other.title")}</p>
      <p className="[overflow-wrap:anywhere]">{t(textKey, { expected: value(f.expected), found: value(f.found) })}</p>
      {f.challan_id ? (
        <Link href={`/admin/fees/challans/${f.challan_id}`} className="inline-flex min-h-11 items-center self-start font-medium underline [overflow-wrap:anywhere]">
          {t("fchk.openChallan", { no: f.challan_no ?? "" })}
        </Link>
      ) : f.payment_id ? (
        <Link href={`/admin/fees/receipts/${f.payment_id}`} className="inline-flex min-h-11 items-center self-start font-medium underline [overflow-wrap:anywhere]">
          {t("fchk.openReceipt", { no: f.receipt_no ?? "" })}
        </Link>
      ) : null}
    </Card>
  );
}
