import { notFound } from "next/navigation";
import { ApiParentMorePage } from "@/components/parent/api-pages";
import { isApiMode } from "@/lib/tenant";

// API mode only.
export default function Page() {
  if (!isApiMode()) notFound();
  return <ApiParentMorePage />;
}
