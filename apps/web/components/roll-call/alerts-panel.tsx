import Link from "next/link";
import { UndoForm } from "@/components/roll-call/undo-form";
import { LoadProblem, Pill } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { pageCount } from "@/lib/parent/views";
import { scall, signal } from "@/lib/school/api";

/** The office's view of one day's parent alerts: how they went and whose parents were not reached. */
export async function AlertsPanel({ date, page, canEdit, canOpenStudent }: { date: string; page: number; canEdit: boolean; canOpenStudent: boolean }) {
  const t = getT();
  const [day, settings] = await Promise.all([
    scall((c) => c.GET("/api/v1/attendance/alerts", { params: { query: { date, page } }, cache: "no-store", signal: signal() })),
    canEdit ? scall((c) => c.GET("/api/v1/attendance/alerts/settings", { cache: "no-store", signal: signal() })) : null,
  ]);
  if (day.kind !== "ok") return <LoadProblem result={day} />;
  const { messages, items, total, page_size, sending_configured } = day.data;
  const pages = pageCount(total, page_size);
  const counts = [
    ["al.office.waiting", messages.waiting],
    ["al.office.sent", messages.sent],
    ["al.office.failed", messages.failed],
    ["al.office.expired", messages.expired],
  ] as const;
  const problems = [
    ["al.office.problem.failed", day.data.children_failed],
    ["al.office.problem.no_login", day.data.children_no_login],
    ["al.office.problem.no_phone", day.data.children_no_phone],
  ] as const;
  const to = (next: number) => `/admin/attendance?${new URLSearchParams({ date, alerts_page: String(next) })}`;

  return (
    <Card className="flex flex-col gap-3 [overflow-wrap:anywhere]" data-testid="alerts-panel">
      <CardTitle>{t("al.office.title")}</CardTitle>
      <p className="text-sm text-muted-foreground">{t("al.office.scope")}</p>
      {sending_configured ? null : (
        <p role="alert" className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-900">
          {t("al.office.notSetUp")}
        </p>
      )}
      <p className="text-sm font-medium">{t("al.office.messages")}</p>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {counts.map(([key, n]) => (
          <div key={key} className="rounded-md bg-muted p-2">
            <dt className="text-xs text-muted-foreground">{t(key)}</dt>
            <dd className="text-lg font-semibold">{n}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm font-medium">{t("al.office.notReached")}</p>
      {total === 0 ? (
        <p className="text-sm text-muted-foreground">{t("al.office.allReached")}</p>
      ) : (
        <>
          <ul className="text-sm">
            {problems.map(([key, n]) => (
              <li key={key} className="flex justify-between gap-2">
                <span>{t(key)}</span>
                <span className="font-semibold">{n}</span>
              </li>
            ))}
          </ul>
          <details open={page > 1}>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium underline">{t("al.office.show", { count: String(total) })}</summary>
            <ul className="flex flex-col divide-y">
              {items.map((child) => (
                <li key={child.student_id} className="flex flex-col gap-1 py-2">
                  {canOpenStudent ? (
                    <Link href={`/admin/students/${child.student_id}`} className="inline-flex min-h-11 items-center self-start font-medium underline">
                      <bdi>{child.name}</bdi>
                    </Link>
                  ) : (
                    <bdi className="font-medium">{child.name}</bdi>
                  )}
                  <span className="text-sm text-muted-foreground">
                    {t("al.office.student", { class: child.class_name, section: child.section_name, no: child.admission_no })}
                  </span>
                  <span>
                    <Pill tone="warn">{t(`al.office.problem.${child.problem}`)}</Pill>
                  </span>
                </li>
              ))}
            </ul>
            {pages > 1 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-sm">
                {page > 1 ? (
                  <Link href={to(page - 1)} className={buttonVariants({ variant: "outline" })}>
                    {t("al.office.prev")}
                  </Link>
                ) : null}
                <span>{t("al.office.page", { page: String(page), pages: String(pages) })}</span>
                {page < pages ? (
                  <Link href={to(page + 1)} className={buttonVariants({ variant: "outline" })}>
                    {t("al.office.next")}
                  </Link>
                ) : null}
              </div>
            ) : null}
          </details>
        </>
      )}
      {settings?.kind === "ok" ? <UndoForm minutes={settings.data.undo_minutes} /> : null}
    </Card>
  );
}
