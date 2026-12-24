import { FeeListReportPage, type FeeListParams } from "@/components/fee-desk/fee-list-report";

export default async function Page({ searchParams }: { searchParams: Promise<FeeListParams> }) {
  return <FeeListReportPage params={await searchParams} />; // 404 in mock mode
}
