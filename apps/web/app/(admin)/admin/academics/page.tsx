import { notFound } from "next/navigation";
import { ApiAcademicsPage } from "@/components/students/academics-page";
import { isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode()) notFound(); // prototype mock mode has no setup screens
  return <ApiAcademicsPage />;
}
