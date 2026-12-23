import { RegisterStudent } from "@/components/admin/register-student";
import { ApiNewStudentPage } from "@/components/students/new-student-page";
import { requireSection } from "@/lib/section-guard";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<{ family?: string; fno?: string; fq?: string }> }) {
  if (isApiMode()) return <ApiNewStudentPage params={await searchParams} />;
  await requireSection("students");
  return <RegisterStudent />;
}
