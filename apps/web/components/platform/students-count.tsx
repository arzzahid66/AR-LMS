import { formatCount } from "@/lib/format";
import { getT } from "@/lib/i18n";
import type { SchoolDetail } from "@/lib/platform/api";

/** Active students against the plan's limit. Over the limit is a note for us: the school is never blocked. */
export function StudentsCount({ school }: { school: Pick<SchoolDetail, "students_count" | "students_cap" | "over_cap"> }) {
  const t = getT();
  const count = formatCount(school.students_count);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="tabular-nums">{school.students_cap === null ? count : t("platform.students.ofCap", { count, cap: formatCount(school.students_cap) })}</span>
      {school.over_cap ? <span className="whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">{t("platform.students.over")}</span> : null}
    </span>
  );
}
