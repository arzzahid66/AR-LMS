import { notFound } from "next/navigation";
import { ApiLeavePage } from "@/components/roll-call/leave-page";
import { leaveEnabled } from "@/lib/leave/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !leaveEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ApiLeavePage base="/admin/attendance" status={one(q.status)} page={one(q.page)} />;
}
