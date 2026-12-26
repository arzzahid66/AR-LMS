import { Pill, RowLink } from "@/components/school/bits";
import { getT } from "@/lib/i18n";
import { scall, signal } from "@/lib/school/api";

/** The way to the leave requests from the attendance page, with how many are waiting. */
export async function LeaveCount({ href }: { href: string }) {
  const t = getT();
  const r = await scall((c) => c.GET("/api/v1/attendance/leave-requests", { params: { query: { page_size: 1 } }, cache: "no-store", signal: signal() }));
  if (r.kind === "forbidden") return null;
  const waiting = r.kind === "ok" ? r.data.waiting : null;
  return (
    <RowLink href={href}>
      <span className="flex items-center justify-between gap-3" data-testid="leave-count">
        <span className="min-w-0 break-words font-semibold">{t("lv.school.title")}</span>
        {waiting === null ? null : (
          <Pill tone={waiting > 0 ? "warn" : "muted"}>{waiting > 0 ? t("lv.school.waiting", { count: String(waiting) }) : t("lv.school.noneWaiting")}</Pill>
        )}
      </span>
    </RowLink>
  );
}
