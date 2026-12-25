import { ApiParentHomePage } from "@/components/parent/api-pages";
import { ParentHome } from "@/components/parent/parent-home";
import { isApiMode } from "@/lib/tenant";

export default function Page() {
  return isApiMode() ? <ApiParentHomePage /> : <ParentHome />;
}
