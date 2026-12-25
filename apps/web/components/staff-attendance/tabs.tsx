import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { getT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

function Tabs({ label, items }: { label: string; items: { href: string; text: string; active: boolean }[] }) {
  return (
    <nav aria-label={label} className="grid grid-cols-2 gap-1 md:max-w-md">
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          aria-current={i.active ? "page" : undefined}
          className={cn(buttonVariants({ variant: i.active ? "default" : "outline" }), "h-auto min-h-11 whitespace-normal px-2 py-1 text-center leading-tight")}
        >
          {i.text}
        </Link>
      ))}
    </nav>
  );
}

/** Students | Staff, for people who may open both. */
export function AttendanceTabs({ active }: { active: "students" | "staff" }) {
  const t = getT();
  return (
    <Tabs
      label={t("sta.tabs")}
      items={[
        { href: "/admin/attendance", text: t("sta.tab.students"), active: active === "students" },
        { href: "/admin/attendance/staff", text: t("sta.tab.staff"), active: active === "staff" },
      ]}
    />
  );
}

export function StaffViewTabs({ active, branchId, month }: { active: "sheet" | "report"; branchId: string; month?: string }) {
  const t = getT();
  return (
    <Tabs
      label={t("sta.views")}
      items={[
        { href: `/admin/attendance/staff?branch_id=${branchId}`, text: t("sta.view.sheet"), active: active === "sheet" },
        { href: `/admin/attendance/staff/report?branch_id=${branchId}${month ? `&month=${month}` : ""}`, text: t("sta.view.report"), active: active === "report" },
      ]}
    />
  );
}
