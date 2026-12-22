import { StudentsList } from "@/components/admin/students-list";
import { requireSection } from "@/lib/section-guard";

export default async function Page() {
  await requireSection("students");
  return <StudentsList />;
}
