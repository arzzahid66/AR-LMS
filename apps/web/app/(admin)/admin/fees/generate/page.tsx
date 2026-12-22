import { GenerateChallans } from "@/components/admin/generate-challans";
import { requireSection } from "@/lib/section-guard";

export default async function Page() {
  await requireSection("fees");
  return <GenerateChallans />;
}
