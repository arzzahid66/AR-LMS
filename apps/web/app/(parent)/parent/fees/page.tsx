import { ParentFees } from "@/components/parent/parent-fees";
import { requireSection } from "@/lib/section-guard";

export default async function Page() {
  await requireSection("fees");
  return <ParentFees />;
}
