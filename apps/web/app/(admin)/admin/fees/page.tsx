import { ChallanList } from "@/components/admin/challan-list";
import { ApiFeesPage, type OverviewParams } from "@/components/fee-desk/overview-page";
import { requireSection } from "@/lib/section-guard";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<OverviewParams> }) {
  if (isApiMode()) return <ApiFeesPage params={await searchParams} />;
  await requireSection("fees");
  return <ChallanList />;
}
