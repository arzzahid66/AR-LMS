import { ApiDayView } from "@/components/roll-call/day-view";
import { SectionPlaceholder } from "@/components/section-placeholder";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<{ date?: string; alerts_page?: string }> }) {
  if (isApiMode()) {
    const { date, alerts_page } = await searchParams;
    return <ApiDayView date={date} alertsPage={alerts_page} />;
  }
  return <SectionPlaceholder section="attendance" />; // mock mode: as before
}
