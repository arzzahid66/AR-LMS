import type { components } from "@fss/api-client";
import { StatusChips } from "@/components/roll-call/bits";
import { Pill, RowLink } from "@/components/school/bits";
import { getT } from "@/lib/i18n";

export const sectionName = (s: { class_name: string; section_name: string }) => `${s.class_name} - ${s.section_name}`;

/** One section on a day: name, students, marked or not, counts. */
export function SectionCard({ section, href, note }: { section: components["schemas"]["SectionDay"]; href: string; note?: string }) {
  const t = getT();
  return (
    <RowLink href={href}>
      <span className="flex items-start gap-3">
        <span className="min-w-0 flex-1">
          <span className="block break-words font-semibold">{sectionName(section)}</span>
          <span className="block text-sm text-muted-foreground">
            {[t("teacher.studentsCount", { count: String(section.student_count) }), note].filter(Boolean).join(" · ")}
          </span>
        </span>
        <Pill tone={section.marked ? "good" : "warn"}>{section.marked ? t("teacher.marked") : t("teacher.notMarked")}</Pill>
      </span>
      {section.marked ? (
        <span className="flex flex-wrap items-center gap-1.5">
          <StatusChips counts={section.counts} hideZero />
          {section.unmarked > 0 ? <span className="text-xs text-muted-foreground">{t("rc.unmarkedCount", { count: String(section.unmarked) })}</span> : null}
        </span>
      ) : null}
    </RowLink>
  );
}
