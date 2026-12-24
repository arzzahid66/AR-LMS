import { GenerateChallans } from "@/components/admin/generate-challans";
import { ApiGeneratePage } from "@/components/fee-desk/generate-page";
import { requireSection } from "@/lib/section-guard";
import { isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (isApiMode()) return <ApiGeneratePage />;
  await requireSection("fees");
  return <GenerateChallans />;
}
