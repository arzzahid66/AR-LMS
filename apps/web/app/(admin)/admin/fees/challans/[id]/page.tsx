import { ChallanDetail } from "@/components/admin/challan-detail";
import { requireSection } from "@/lib/section-guard";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requireSection("fees");
  const { id } = await params;
  return <ChallanDetail id={id} />;
}
