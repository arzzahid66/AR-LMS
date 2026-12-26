import { notFound } from "next/navigation";
import { ApiParentLoginsPage } from "@/components/students/parent-logins-page";
import { isApiMode } from "@/lib/tenant";

// API mode only.
export default async function Page({ searchParams }: { searchParams: Promise<{ section_id?: string }> }) {
  if (!isApiMode()) notFound();
  return <ApiParentLoginsPage params={await searchParams} />;
}
