import { ApiParentHomePage } from "@/components/parent/api-parent-home";
import { ParentHome } from "@/components/parent/parent-home";
import { one } from "@/lib/parent/views";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return isApiMode() ? <ApiParentHomePage childId={one((await searchParams).child)} /> : <ParentHome />;
}
