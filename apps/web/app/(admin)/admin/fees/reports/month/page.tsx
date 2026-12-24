import { MonthReportPage, type MonthParams } from "@/components/fee-desk/month-report";

export default async function Page({ searchParams }: { searchParams: Promise<MonthParams> }) {
  return <MonthReportPage params={await searchParams} />; // 404 in mock mode
}
