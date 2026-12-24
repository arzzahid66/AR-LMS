import { ApiStudentFeesPage } from "@/components/fee-desk/student-page";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <ApiStudentFeesPage studentId={(await params).id} />; // 404 in mock mode
}
