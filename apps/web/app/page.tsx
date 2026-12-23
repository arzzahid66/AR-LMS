import { redirect } from "next/navigation";
import { ROLE_HOME } from "@/lib/roles";
import { getRole } from "@/lib/session";
import { isApiMode } from "@/lib/tenant";

export default async function Home() {
  if (isApiMode()) redirect("/home"); // signed out → login, first login → change password
  const role = await getRole();
  redirect(role ? ROLE_HOME[role] : "/login");
}
