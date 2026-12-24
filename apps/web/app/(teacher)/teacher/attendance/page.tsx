import { redirect } from "next/navigation";
import { ApiSheetPage } from "@/components/roll-call/sheet-page";
import { MarkAttendance } from "@/components/teacher/mark-attendance";
import { requireSection } from "@/lib/section-guard";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<{ section?: string }> }) {
  const { section } = await searchParams;
  // API mode: today's sheet of one section (the layout checks sign-in and permission, the API the section).
  if (isApiMode()) {
    if (!section) redirect("/teacher");
    return <ApiSheetPage sectionId={section} />;
  }
  await requireSection("attendance");
  return <MarkAttendance sectionId={section} />;
}
