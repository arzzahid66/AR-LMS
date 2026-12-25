import { StaffMemberPage } from "@/components/staff-attendance/member-page";

export default async function Page({ params, searchParams }: { params: Promise<{ staffId: string }>; searchParams: Promise<{ month?: string; branch_id?: string }> }) {
  const { month, branch_id } = await searchParams;
  return <StaffMemberPage staffId={(await params).staffId} month={month} branchId={branch_id} />; // 404 in mock mode
}
