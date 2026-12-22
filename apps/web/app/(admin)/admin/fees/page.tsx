import { ChallanList } from "@/components/admin/challan-list";
import { requireSection } from "@/lib/section-guard";

export default async function Page() {
  await requireSection("fees");
  return <ChallanList />;
}
