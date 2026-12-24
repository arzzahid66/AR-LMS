import { ChallanDetail } from "@/components/admin/challan-detail";
import { ApiChallanPage } from "@/components/fee-desk/challan-page";
import { requireSection } from "@/lib/section-guard";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  if (isApiMode()) return <ApiChallanPage id={(await params).id} />;
  await requireSection("fees");
  const { id } = await params;
  return <ChallanDetail id={id} />;
}
