import { AttendanceTabs } from "@/components/staff-attendance/tabs";
import { PageHeader } from "@/components/school/bits";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/school/permissions";
import type { BranchChoice } from "@/lib/staff-attendance/access";

/** Title, and the Students | Staff tabs when the user may open the student day view too. */
export function StaffHeader({ permissions, title }: { permissions: string[]; title?: string }) {
  const t = getT();
  return (
    <>
      <PageHeader title={title ?? t("sta.title")} description={t("sta.desc")} />
      {can(permissions, "attendance.view") && can(permissions, "academics.manage") ? <AttendanceTabs active="staff" /> : null}
    </>
  );
}

/** The branch box of the filter forms; a hidden value when there is only one. */
export function BranchField({ branches, value }: { branches: BranchChoice[]; value: string }) {
  const t = getT();
  if (branches.length < 2) return <input type="hidden" name="branch_id" value={value} />;
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
      {t("acd.setup.branch")}
      <select key={value} name="branch_id" defaultValue={value} className={fieldClass}>
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function NoBranch() {
  return (
    <Card role="alert">
      <CardDescription>{getT()("sta.noBranch")}</CardDescription>
    </Card>
  );
}
