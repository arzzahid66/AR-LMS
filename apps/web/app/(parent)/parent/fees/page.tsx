import { ApiParentFeesPage } from "@/components/parent/api-fees";
import { ParentFees } from "@/components/parent/parent-fees";
import { requireModule } from "@/lib/parent/data";
import { one, pageParam } from "@/lib/parent/views";
import { requireSection } from "@/lib/section-guard";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (isApiMode()) {
    await requireModule("fees");
    const q = await searchParams;
    return <ApiParentFeesPage childId={one(q.child)} page={pageParam(one(q.page))} paymentsPage={pageParam(one(q.ppage))} />;
  }
  await requireSection("fees");
  return <ParentFees />;
}
