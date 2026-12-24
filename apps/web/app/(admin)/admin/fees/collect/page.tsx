import { CollectFee } from "@/components/admin/collect-fee";
import { ApiCollectPage } from "@/components/fee-desk/collect-page";
import { requireSection } from "@/lib/section-guard";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<{ challan?: string; q?: string; student?: string }> }) {
  if (isApiMode()) {
    const { q, student } = await searchParams;
    return <ApiCollectPage q={q} studentId={student} />;
  }
  await requireSection("fees");
  const { challan } = await searchParams;
  return <CollectFee initialChallanId={challan} />;
}
