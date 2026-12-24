import { ApiDayView } from "@/components/roll-call/day-view";
import { SectionPlaceholder } from "@/components/section-placeholder";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  if (isApiMode()) return <ApiDayView date={(await searchParams).date} />;
  return <SectionPlaceholder section="attendance" />; // mock mode: as before
}
