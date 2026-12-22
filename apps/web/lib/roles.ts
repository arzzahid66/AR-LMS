export const ROLES = ["super_admin", "admin", "accountant", "teacher", "parent"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_COOKIE = "fss_role";

/** Home path of each role's area. Accountant shares the admin area with a smaller menu. */
export const ROLE_HOME: Record<Role, string> = {
  super_admin: "/platform",
  admin: "/admin",
  accountant: "/admin",
  teacher: "/teacher",
  parent: "/parent",
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}
