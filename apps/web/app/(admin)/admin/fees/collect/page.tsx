import { CollectFee } from "@/components/admin/collect-fee";
import { requireSection } from "@/lib/section-guard";

export default async function Page({ searchParams }: { searchParams: Promise<{ challan?: string }> }) {
  await requireSection("fees");
  const { challan } = await searchParams;
  return <CollectFee initialChallanId={challan} />;
}
