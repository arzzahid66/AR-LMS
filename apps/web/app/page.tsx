import { redirect } from "next/navigation";
import { ROLE_HOME } from "@/lib/roles";
import { getRole } from "@/lib/session";

export default async function Home() {
  const role = await getRole();
  redirect(role ? ROLE_HOME[role] : "/login");
}
