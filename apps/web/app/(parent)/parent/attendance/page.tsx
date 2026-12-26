import { ApiParentAttendancePage } from "@/components/parent/api-attendance";
import { ParentAttendance } from "@/components/parent/parent-attendance";
import { monthParam, one } from "@/lib/parent/views";
import { requireSection } from "@/lib/section-guard";
import { requireModule } from "@/lib/parent/data";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (isApiMode()) {
    await requireModule("attendance");
    const q = await searchParams;
    return <ApiParentAttendancePage childId={one(q.child)} month={monthParam(one(q.month))} />;
  }
  await requireSection("attendance");
  return <ParentAttendance />;
}
