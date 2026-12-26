import { notFound } from "next/navigation";
import { ApiParentLeavePage } from "@/components/parent/api-leave";
import { leaveEnabled } from "@/lib/leave/flags";
import { one, pageParam } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !leaveEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ApiParentLeavePage childId={one(q.child)} page={pageParam(one(q.page))} />;
}
