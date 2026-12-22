import { ParentAttendance } from "@/components/parent/parent-attendance";
import { requireSection } from "@/lib/section-guard";

export default async function Page() {
  await requireSection("attendance");
  return <ParentAttendance />;
}
