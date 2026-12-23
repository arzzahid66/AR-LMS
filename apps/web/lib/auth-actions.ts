"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ROLE_COOKIE, ROLE_HOME, isRole } from "@/lib/roles";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { isApiMode } from "@/lib/tenant";

// Prototype mock login: no password, just the chosen role. Mock mode only: in API mode the real
// login (lib/auth/actions.ts) is the only way in, and this action refuses.
export async function signIn(formData: FormData) {
  const role = formData.get("role");
  if (isApiMode() || !isRole(role)) redirect("/login");
  (await cookies()).set(ROLE_COOKIE, role, { path: "/", sameSite: "lax", httpOnly: true });
  redirect(ROLE_HOME[role]);
}

export async function signOut() {
  if ((await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  (await cookies()).delete(ROLE_COOKIE);
  redirect("/login");
}
