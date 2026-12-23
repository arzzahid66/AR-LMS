import { StudentDetail } from "@/components/admin/student-detail";
import { ApiStudentDetailPage } from "@/components/students/student-detail-page";
import { requireSection } from "@/lib/section-guard";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (isApiMode()) return <ApiStudentDetailPage id={id} />;
  await requireSection("students");
  return <StudentDetail id={id} />;
}
