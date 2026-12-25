import { StaffMemberPage } from "@/components/staff-attendance/member-page";

export default async function Page({ params, searchParams }: { params: Promise<{ staffId: string }>; searchParams: Promise<{ month?: string; branch_id?: string; only_absent_late?: string }> }) {
  const { month, branch_id, only_absent_late } = await searchParams;
  return <StaffMemberPage staffId={(await params).staffId} month={month} branchId={branch_id} only={only_absent_late === "true"} />; // 404 in mock mode
}
