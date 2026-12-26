import { notFound } from "next/navigation";
import { ApiParentChallanPage } from "@/components/parent/api-fees";
import { requireModule } from "@/lib/parent/data";
import { one } from "@/lib/parent/views";
import { isApiMode } from "@/lib/tenant";

// API mode only.
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ challanId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode()) notFound();
  await requireModule("fees");
  return <ApiParentChallanPage challanId={(await params).challanId} childId={one((await searchParams).child)} />;
}
