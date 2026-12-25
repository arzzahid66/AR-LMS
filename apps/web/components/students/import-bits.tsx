import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { formatCount } from "@/lib/format";
import { getT } from "@/lib/i18n";
import type { Report } from "@/lib/students/import";

export function Figure({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-muted px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{formatCount(value)}</dd>
    </div>
  );
}

/** After the import: counts only (the uploaded rows are cleared). */
export function ImportSummary({ summary }: { summary: NonNullable<Report["summary"]> }) {
  const t = getT();
  return (
    <Card role="status" className="flex flex-col gap-3">
      <CardTitle>{t("imp.done.title", { count: formatCount(summary.imported) })}</CardTitle>
      <dl className="grid grid-cols-2 gap-2 md:grid-cols-3">
        <Figure label={t("imp.done.imported")} value={summary.imported} />
        <Figure label={t("imp.done.families")} value={summary.families_created} />
        <Figure label={t("imp.done.guardians")} value={summary.guardians_created} />
        <Figure label={t("imp.done.skipped")} value={summary.skipped} />
        <Figure label={t("imp.done.errors")} value={summary.errors} />
      </dl>
      {summary.errors > 0 ? <p className="text-sm">{t("imp.done.errorsNote")}</p> : null}
      <Link href="/admin/students" className={buttonVariants()}>
        {t("imp.done.students")}
      </Link>
      <Link href="/admin/students/import" className={buttonVariants({ variant: "outline" })}>
        {t("imp.done.another")}
      </Link>
    </Card>
  );
}
