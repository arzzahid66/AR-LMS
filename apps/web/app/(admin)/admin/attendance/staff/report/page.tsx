import { StaffReportPage, type ReportParams } from "@/components/staff-attendance/report-page";

export default async function Page({ searchParams }: { searchParams: Promise<ReportParams> }) {
  return <StaffReportPage params={await searchParams} />; // 404 in mock mode
}
