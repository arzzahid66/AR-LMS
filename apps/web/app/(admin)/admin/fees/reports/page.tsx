import { CollectionReportPage, type CollectionParams } from "@/components/fee-desk/collection-report";

export default async function Page({ searchParams }: { searchParams: Promise<CollectionParams> }) {
  return <CollectionReportPage params={await searchParams} />; // 404 in mock mode
}
