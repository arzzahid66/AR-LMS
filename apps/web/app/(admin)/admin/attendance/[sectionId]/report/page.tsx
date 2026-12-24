import { ApiReportPage } from "@/components/roll-call/report-page";

export default async function Page({ params, searchParams }: { params: Promise<{ sectionId: string }>; searchParams: Promise<{ month?: string }> }) {
  return <ApiReportPage sectionId={(await params).sectionId} month={(await searchParams).month} />;
}
