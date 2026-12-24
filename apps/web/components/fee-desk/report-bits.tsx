import Link from "next/link";
import type { ReactNode } from "react";
import { PrintButton } from "@/components/fee-desk/print-button";
import { PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { query, REPORTS, reportPath, type ReportKey } from "@/lib/fee-desk/report";
import { getT } from "@/lib/i18n";
import { getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

/** Reads of a report may take longer than other pages. */
export const reportSignal = () => AbortSignal.timeout(20_000);

/** Title and the three report tabs; not printed. */
export function ReportHeader({ active }: { active: ReportKey }) {
  const t = getT();
  return (
    <div className="print:hidden">
      <PageHeader title={t("rep.title")} back={{ href: "/admin/fees", label: t("fd.backFees") }} />
      <nav aria-label={t("rep.title")} className="grid grid-cols-3 gap-1">
        {REPORTS.map((r) => (
          <Link
            key={r}
            href={reportPath(r)}
            aria-current={r === active ? "page" : undefined}
            className={cn(buttonVariants({ variant: r === active ? "default" : "outline" }), "h-auto min-h-11 whitespace-normal px-2 py-1 text-center leading-tight")}
          >
            {t(`rep.tab.${r}`)}
          </Link>
        ))}
      </nav>
    </div>
  );
}

/** School name, report and filters at the top of the printed page only. */
export async function PrintHeading({ title, detail }: { title: string; detail: string }) {
  const school = await getCurrentTenant();
  return (
    <header className="hidden items-center gap-3 border-b pb-2 print:flex">
      {school.branding.logo_url ? (
        // eslint-disable-next-line @next/next/no-img-element -- small school logo from branding
        <img src={school.branding.logo_url} alt="" width={40} height={40} className="size-10 shrink-0" />
      ) : null}
      <div>
        <p className="font-semibold">{school.tenant.name}</p>
        <p className="text-sm">
          {title}: {detail}
        </p>
      </div>
    </header>
  );
}

/** Download CSV (same filters, through our own server) and print. A plain <a>: no prefetch of a file. */
export function ReportActions({ report, filters, failed }: { report: ReportKey; filters: Record<string, string | undefined>; failed: boolean }) {
  const t = getT();
  return (
    <div className="flex flex-col gap-2 print:hidden">
      {failed ? (
        <p role="alert" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
          {t("rep.downloadFailed")}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <a href={`/admin/fees/reports/download/${report}?${query(filters)}`} className={buttonVariants({ variant: "outline" })}>
          {t("rep.download")}
        </a>
        <PrintButton label={t("rep.print")} />
      </div>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <Card>
      <CardDescription>{children}</CardDescription>
    </Card>
  );
}
