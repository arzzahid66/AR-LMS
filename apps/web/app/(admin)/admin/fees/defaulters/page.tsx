import { ApiDefaultersPage } from "@/components/fee-desk/defaulters-page";

export default async function Page({ searchParams }: { searchParams: Promise<{ class_id?: string }> }) {
  return <ApiDefaultersPage classId={(await searchParams).class_id} />; // 404 in mock mode
}
