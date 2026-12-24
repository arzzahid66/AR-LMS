// Permission helpers for the school admin screens. Pure (no Next.js imports). The menus follow the
// signed-in user's permissions from GET /auth/me; the API stays the real check.
import type { MessageKey } from "@/messages/en";

export const can = (permissions: readonly string[], key: string) => permissions.includes(key);

export type SettingsItem = { section: string; perm: string; titleKey: MessageKey; descKey: MessageKey };

export const SETTINGS_ITEMS: readonly SettingsItem[] = [
  { section: "users", perm: "users.view", titleKey: "sch.users.title", descKey: "sch.users.desc" },
  { section: "roles", perm: "roles.view", titleKey: "sch.roles.title", descKey: "sch.roles.desc" },
  { section: "branches", perm: "branches.view", titleKey: "sch.branches.title", descKey: "sch.branches.desc" },
  { section: "sessions", perm: "sessions.view", titleKey: "sch.sessions.title", descKey: "sch.sessions.desc" },
];

/** Where "Attendance" leads: the office day view for `academics.manage`, else own classes. Null = no menu. */
export function attendanceHref(permissions: readonly string[]): string | null {
  if (!can(permissions, "attendance.view")) return null;
  return can(permissions, "academics.manage") ? "/admin/attendance" : "/teacher";
}

/** Settings areas this user may open (hidden when the `<area>.view` permission is missing). */
export function settingsItems(permissions: readonly string[]): SettingsItem[] {
  return SETTINGS_ITEMS.filter((item) => can(permissions, item.perm));
}

const AREA_LABELS: Record<string, MessageKey> = {
  users: "sch.area.users",
  roles: "sch.area.roles",
  branches: "sch.area.branches",
  sessions: "sch.area.sessions",
  settings: "sch.area.settings",
  students: "sch.area.students",
  academics: "sch.area.academics",
  staff: "sch.area.staff",
  attendance: "sch.area.attendance",
  fees: "sch.area.fees",
  announcements: "sch.area.announcements",
};

export type PermissionRow = { area: string; labelKey: MessageKey | null; view?: string; manage?: string; reverse?: string };

/** `users.view` + `users.manage` -> one row per area (catalog order); `fees.reverse` is its own column. Unknown actions are ignored. */
export function groupPermissions(keys: readonly string[]): PermissionRow[] {
  const rows = new Map<string, PermissionRow>();
  for (const key of keys) {
    const [area, action] = key.split(".");
    if (!area || (action !== "view" && action !== "manage" && action !== "reverse")) continue;
    const row = rows.get(area) ?? { area, labelKey: AREA_LABELS[area] ?? null };
    row[action] = key;
    rows.set(area, row);
  }
  return [...rows.values()];
}

/** Branches a picker may offer. `allowed` null = the user has all-branch scope. */
export function branchChoices<B extends { id: string }>(allowed: readonly string[] | null, branches: readonly B[]): B[] {
  return allowed === null ? [...branches] : branches.filter((b) => allowed.includes(b.id));
}

/** Role key for the API, from the name a person typed: "Front Desk" -> "front_desk". Null when no letters/digits. */
export function roleKeyFromName(name: string): string | null {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (slug === "") return null;
  const key = /^[a-z]/.test(slug) ? slug : `r_${slug}`;
  const cut = key.slice(0, 40).replace(/_+$/, "");
  return cut.length >= 2 ? cut : `${cut}_x`.slice(0, 40);
}
