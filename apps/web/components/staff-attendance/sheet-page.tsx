import { AttendanceProblem } from "@/components/roll-call/bits";
import { NoAccess } from "@/components/school/bits";
import { BranchField, NoBranch, StaffHeader } from "@/components/staff-attendance/header";
import { StaffSheetForm } from "@/components/staff-attendance/sheet-form";
import { StaffViewTabs } from "@/components/staff-attendance/tabs";
import { buttonVariants } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { formatDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { isoDate } from "@/lib/roll-call/sheet";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { pickBranch, staffAccess, staffBranches } from "@/lib/staff-attendance/access";

export type SheetParams = { branch_id?: string; date?: string };

/** API mode: one branch's staff sheet for a day (no date = the school's today). */
export async function StaffSheetPage({ params }: { params: SheetParams }) {
  const t = getT();
  const { me, allowed } = await staffAccess("/admin/attendance/staff");
  if (!allowed) return <NoAccess />;
  const branches = await staffBranches(me);
  const branch = pickBranch(branches, params.branch_id);
  const header = <StaffHeader permissions={me.permissions} />;
  if (!branch) {
    return (
      <>
        {header}
        <NoBranch />
      </>
    );
  }
  const date = isoDate(params.date);
  const sheet = await scall((c) =>
    c.GET("/api/v1/attendance/staff/sheet", { params: { query: { branch_id: branch.id, date } }, cache: "no-store", signal: signal() }),
  );
  if (sheet.kind !== "ok") {
    return (
      <>
        {header}
        <AttendanceProblem result={sheet} back={{ href: `/admin/attendance/staff?branch_id=${branch.id}`, label: t("rc.backToday") }} />
      </>
    );
  }
  const data = sheet.data;
  return (
    <div className="flex max-w-3xl flex-col gap-3">
      {header}
      <StaffViewTabs active="sheet" branchId={branch.id} month={data.date.slice(0, 7)} />
      {/* key: the inputs show this view's values after navigating */}
      <form key={`${branch.id}-${data.date}`} action="/admin/attendance/staff" className="flex flex-col gap-2">
        <BranchField branches={branches} value={branch.id} />
        <div className="flex items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium md:max-w-56">
            {t("rc.date")}
            <input type="date" name="date" defaultValue={data.date} max={data.today} required className={fieldClass} />
          </label>
          <button type="submit" className={buttonVariants({ variant: "outline" })}>
            {t("rc.show")}
          </button>
        </div>
      </form>
      <p className="text-sm text-muted-foreground">
        {formatDate(data.date)} · {t("sta.marked", { marked: String(data.staff.filter((s) => s.status).length), total: String(data.staff.length) })}
      </p>
      {/* key: what was typed belongs to one branch and day */}
      <StaffSheetForm key={`${branch.id}-${data.date}`} sheet={data} canManage={can(me.permissions, "staff.manage")} />
    </div>
  );
}
