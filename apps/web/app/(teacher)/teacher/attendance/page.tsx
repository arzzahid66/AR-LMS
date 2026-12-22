import { MarkAttendance } from "@/components/teacher/mark-attendance";
import { requireSection } from "@/lib/section-guard";

export default async function Page({ searchParams }: { searchParams: Promise<{ section?: string }> }) {
  await requireSection("attendance");
  const { section } = await searchParams;
  return <MarkAttendance sectionId={section} />;
}
