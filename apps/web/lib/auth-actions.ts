"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ROLE_COOKIE, ROLE_HOME, isRole } from "@/lib/roles";

// Prototype mock login: no password, just the chosen role. Real auth (JWT, argon2) is M1.
export async function signIn(formData: FormData) {
  const role = formData.get("role");
  if (!isRole(role)) redirect("/login");
  (await cookies()).set(ROLE_COOKIE, role, { path: "/", sameSite: "lax", httpOnly: true });
  redirect(ROLE_HOME[role]);
}

export async function signOut() {
  (await cookies()).delete(ROLE_COOKIE);
  redirect("/login");
}
