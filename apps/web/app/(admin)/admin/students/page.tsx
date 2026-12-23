import { StudentsList } from "@/components/admin/students-list";
import { ApiStudentsPage } from "@/components/students/students-page";
import { requireSection } from "@/lib/section-guard";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  if (isApiMode()) return <ApiStudentsPage params={await searchParams} />;
  await requireSection("students");
  return <StudentsList />;
}
