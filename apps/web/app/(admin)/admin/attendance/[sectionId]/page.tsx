import { ApiSheetPage } from "@/components/roll-call/sheet-page";
import { NoAccess } from "@/components/school/bits";
import { isoDate } from "@/lib/roll-call/sheet";
import { settingsUser } from "@/lib/school/access";
import { can } from "@/lib/school/permissions";

export default async function Page({ params, searchParams }: { params: Promise<{ sectionId: string }>; searchParams: Promise<{ date?: string }> }) {
  const { sectionId } = await params;
  const me = await settingsUser("/admin/attendance");
  if (!can(me.permissions, "attendance.view")) return <NoAccess />;
  return <ApiSheetPage sectionId={sectionId} date={isoDate((await searchParams).date)} office />;
}
