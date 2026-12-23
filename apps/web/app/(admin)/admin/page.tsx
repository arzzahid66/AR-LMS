import { redirect } from "next/navigation";
import { AdminDashboard } from "@/components/admin/dashboard";
import { isApiMode } from "@/lib/tenant";

export default function Page() {
  if (isApiMode()) redirect("/admin/settings"); // the dashboard is still mock data: not shown with the real API
  return <AdminDashboard />;
}
