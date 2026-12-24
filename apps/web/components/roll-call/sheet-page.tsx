import Link from "next/link";
import { notFound } from "next/navigation";
import { AttendanceProblem } from "@/components/roll-call/bits";
import { MarkingSheet } from "@/components/roll-call/marking-sheet";
import { sectionName } from "@/components/roll-call/section-card";
import { PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { UUID_RE, scall, signal } from "@/lib/school/api";

/** One section's sheet for a day (`date` undefined = the school's today). `office` adds the report link. */
export async function ApiSheetPage({ sectionId, date, office }: { sectionId: string; date?: string; office?: boolean }) {
  const t = getT();
  if (!UUID_RE.test(sectionId)) notFound();
  const sheet = await scall((c) =>
    c.GET("/api/v1/attendance/sections/{section_id}", {
      params: { path: { section_id: sectionId }, query: { date } },
      cache: "no-store",
      signal: signal(),
    }),
  );
  const base = office ? "/admin/attendance" : "/teacher";
  if (sheet.kind !== "ok") return <AttendanceProblem result={sheet} back={{ href: base, label: t("rc.backToday") }} />;
  const data = sheet.data;
  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title={sectionName(data)}
        description={formatDate(data.date)}
        back={{ href: office ? `${base}?date=${data.date}` : base, label: office ? t("rc.backDay") : t("rc.backClasses") }}
      />
      {office ? (
        <Link href={`/admin/attendance/${sectionId}/report?month=${data.date.slice(0, 7)}`} className={buttonVariants({ variant: "outline", className: "self-start" })}>
          {t("rc.report.open")}
        </Link>
      ) : null}
      {/* key: a fresh set of taps per section and day */}
      <MarkingSheet key={`${sectionId}-${data.date}`} sheet={data} />
    </div>
  );
}
