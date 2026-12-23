import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ROLE_COOKIE, isRole, type Role } from "@/lib/roles";
import { isApiMode } from "@/lib/tenant";

// Prototype mock session: just the chosen role in a cookie (mock mode only). In API mode the real
// session is lib/auth/api.ts; the role areas open there once roles land (M1 slice 2).
export async function getRole(): Promise<Role | null> {
  if (isApiMode()) return null;
  const value = (await cookies()).get(ROLE_COOKIE)?.value;
  return isRole(value) ? value : null;
}

export async function requireRole(allowed: Role[]): Promise<Role> {
  const role = await getRole();
  if (!role || !allowed.includes(role)) redirect("/login");
  return role;
}
