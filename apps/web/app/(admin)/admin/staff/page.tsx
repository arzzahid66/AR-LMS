import { notFound } from "next/navigation";
import { ApiStaffPage } from "@/components/students/staff-page";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  if (!isApiMode()) notFound(); // prototype mock mode has no staff screens
  return <ApiStaffPage q={(await searchParams).q} />;
}
