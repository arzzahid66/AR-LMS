import Link from "next/link";
import { feeCheckView, type FeeCheckView } from "@/lib/fee-desk/check";
import { formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { scall, signal } from "@/lib/school/api";

export const getFeeCheck = (page = 1) =>
  scall((c) => c.GET("/api/v1/fees/integrity", { params: { query: { page } }, cache: "no-store", signal: signal() }));

/**
 * The nightly fee check: a banner when something is wrong or old, else (with `line`) the "Last checked" line.
 * Wrap in <Suspense>: it never throws for a failing API, and must not hold up the page around it.
 */
export async function FeeCheckNotice({ line }: { line?: boolean }) {
  const view = feeCheckView(await getFeeCheck());
  if (view.kind === "hidden") return null;
  return (
    <>
      <FeeCheckBanner view={view} />
      {/* The banner already says when; the line under it would repeat it. */}
      {line && !(view.kind === "checked" && view.banner) ? <LastChecked view={view} link /> : null}
    </>
  );
}

function FeeCheckBanner({ view }: { view: FeeCheckView }) {
  const t = getT();
  if (view.kind !== "checked" || !view.banner) return null;
  const date = view.checkedAt ? formatDateTime(view.checkedAt) : "";
  return (
    <section data-testid="fee-check-banner" aria-labelledby="fee-check-title" className="flex flex-col gap-1 rounded-xl bg-warning p-3 text-sm text-warning-foreground">
      <h2 id="fee-check-title" className="text-base font-semibold">
        {t(`fchk.banner.${view.banner}Title`)}
      </h2>
      {view.banner === "mismatch" ? (
        <>
          <p>{t("fchk.banner.mismatch", { date, count: String(view.count) })}</p>
          <p>{t("fchk.nothingChanged")}</p>
          {/* Short on a phone: the advice is on the findings page. */}
          <p className="max-sm:hidden">{t("fchk.next")}</p>
        </>
      ) : view.banner === "failed" ? (
        <>
          <p>{t("fchk.banner.failed")}</p>
          <p>{view.checkedAt ? t("fchk.line.lastFinished", { date }) : t("fchk.line.noneFinished")}</p>
          <p className="max-sm:hidden">{t("fchk.banner.failedNext")}</p>
        </>
      ) : (
        <>
          <p>{view.checkedAt ? t("fchk.banner.stale", { date }) : t("fchk.banner.never")}</p>
          <p className="max-sm:hidden">{t("fchk.banner.staleNext")}</p>
        </>
      )}
      {view.banner === "mismatch" && view.state === "failed" ? <p className="font-medium">{t("fchk.latestFailed")}</p> : null}
      <Link href="/admin/fees/check" className="inline-flex min-h-11 min-w-11 items-center self-start font-medium underline">
        {t(view.banner === "mismatch" ? "fchk.seeProblems" : "fchk.details")}
      </Link>
    </section>
  );
}

export function LastChecked({ view, link }: { view: Exclude<FeeCheckView, { kind: "hidden" }>; link?: boolean }) {
  const t = getT();
  let text = t("fchk.line.unreadable");
  if (view.kind === "checked") {
    const date = view.checkedAt ? formatDateTime(view.checkedAt) : "";
    if (view.state === "failed") text = `${t("fchk.latestFailed")} ${view.checkedAt ? t("fchk.line.lastFinished", { date }) : t("fchk.line.noneFinished")}`;
    else text = t(`fchk.line.${view.state}`, { date, count: String(view.count) });
  }
  return (
    <p data-testid="fee-check-line" className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      <span>{text}</span>
      {link && view.kind === "checked" ? (
        <Link href="/admin/fees/check" className="inline-flex min-h-11 min-w-11 items-center justify-center font-medium underline">
          {t("fchk.details")}
        </Link>
      ) : null}
    </p>
  );
}
