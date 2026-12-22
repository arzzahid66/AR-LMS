import { StudentDetail } from "@/components/admin/student-detail";
import { requireSection } from "@/lib/section-guard";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requireSection("students");
  const { id } = await params;
  return <StudentDetail id={id} />;
}
