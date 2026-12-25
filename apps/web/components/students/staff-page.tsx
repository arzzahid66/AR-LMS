import Link from "next/link";
import { LoadProblem, NoAccess, PageHeader, Pill } from "@/components/school/bits";
import { ActionButton } from "@/components/school/action-button";
import { Avatar } from "@/components/students/bits";
import { ShiftForm } from "@/components/students/forms";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { setStaffStatus } from "@/lib/students/actions";
import { hhmm } from "@/lib/staff-attendance/sheet";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";

export async function ApiStaffPage({ q: rawQ }: { q?: string }) {
  const t = getT();
  const me = await settingsUser("/admin/staff");
  if (!can(me.permissions, "staff.view")) return <NoAccess />;
  const q = (rawQ ?? "").trim().slice(0, 100);
  const r = await scall((c) =>
    c.GET("/api/v1/students/staff", { params: { query: { q: q || undefined, page_size: 100 } }, cache: "no-store", signal: signal() }),
  );
  if (r.kind !== "ok") return <LoadProblem result={r} />;
  const manage = can(me.permissions, "staff.manage");
  const shifts = enabledModules(await getCurrentTenant()).includes("attendance");
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title={t("acd.staff.title")} description={t("acd.staff.desc")} />
        {manage ? (
          <Link href="/admin/staff/new" className={buttonVariants()}>
            {t("acd.staff.add")}
          </Link>
        ) : null}
      </div>
      <form role="search" className="flex gap-2">
        <label htmlFor="staff-q" className="sr-only">
          {t("acd.staff.search")}
        </label>
        <input id="staff-q" name="q" type="search" defaultValue={q} placeholder={t("acd.staff.search")} className={fieldClass} />
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          {t("acd.students.searchBtn")}
        </button>
      </form>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {t("acd.staff.count", { shown: String(r.data.items.length), total: String(r.data.total) })}
      </p>
      {r.data.items.length === 0 ? (
        <Card>
          <p className="text-sm">{q ? t("acd.staff.noMatch") : t("acd.staff.empty")}</p>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {r.data.items.map((s) => (
            <li key={s.id}>
              <Card className="flex flex-col gap-2 p-3 md:p-4">
                <div className="flex items-center gap-3">
                  <Avatar name={s.name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{s.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[s.employee_no, s.designation, s.phone].filter(Boolean).join(" · ")}
                    </p>
                    {shifts && (s.shift_start || s.shift_end) ? (
                      <p className="text-xs text-muted-foreground">{t("sta.shift", { start: hhmm(s.shift_start) || "?", end: hhmm(s.shift_end) || "?" })}</p>
                    ) : null}
                  </div>
                  <span className="flex flex-col items-end gap-1">
                    <Pill tone={s.status === "active" ? "good" : "warn"}>{t(`acd.status.${s.status}`)}</Pill>
                    {s.user_id ? <Pill>{t("acd.staff.hasLogin")}</Pill> : null}
                  </span>
                </div>
                {manage && shifts ? (
                  <details>
                    {/* aria-label, not hidden text: the name must stay on the page only once */}
                    <summary aria-label={`${t("acd.staff.shiftTimes")}: ${s.name}`} className="flex min-h-11 cursor-pointer items-center text-sm font-medium underline">
                      {t("acd.staff.shiftTimes")}
                    </summary>
                    <ShiftForm staffId={s.id} start={hhmm(s.shift_start)} end={hhmm(s.shift_end)} />
                  </details>
                ) : null}
                {manage ? (
                  <ActionButton action={setStaffStatus} fields={{ staff_id: s.id, status: s.status === "active" ? "inactive" : "active" }} label={s.status === "active" ? t("acd.staff.deactivate") : t("acd.staff.activate")} variant="ghost" confirm />
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
