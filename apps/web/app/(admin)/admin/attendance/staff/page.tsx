import { StaffSheetPage, type SheetParams } from "@/components/staff-attendance/sheet-page";

export default async function Page({ searchParams }: { searchParams: Promise<SheetParams> }) {
  return <StaffSheetPage params={await searchParams} />; // 404 in mock mode
}
