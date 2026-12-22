import { RegisterStudent } from "@/components/admin/register-student";
import { requireSection } from "@/lib/section-guard";

export default async function Page() {
  await requireSection("students");
  return <RegisterStudent />;
}
