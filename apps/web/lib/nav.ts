import type { MessageKey } from "@/messages/en";
import type { ModuleKey } from "@/mocks/tenants";
import { ROLE_HOME, type Role } from "@/lib/roles";

type NavEntry = { section: string | null; labelKey: MessageKey; module?: ModuleKey; apiOnly?: true };

// section null = the area's home page. `module` = hidden when that module is off for the school.
const NAV: Record<Role, NavEntry[]> = {
  super_admin: [
    { section: null, labelKey: "nav.home" },
    { section: "schools", labelKey: "nav.schools" },
    { section: "feature-flags", labelKey: "nav.featureFlags" },
    { section: "plans", labelKey: "nav.plans", apiOnly: true }, // real screens only with the platform API
    { section: "audit", labelKey: "nav.audit", apiOnly: true },
  ],
  admin: [
    { section: null, labelKey: "nav.dashboard" },
    { section: "students", labelKey: "nav.students", module: "students" },
    { section: "attendance", labelKey: "nav.attendance", module: "attendance" },
    { section: "fees", labelKey: "nav.fees", module: "fees" },
    { section: "announcements", labelKey: "nav.announcements", module: "announcements" },
    { section: "settings", labelKey: "nav.settings" },
  ],
  accountant: [
    { section: null, labelKey: "nav.dashboard" },
    { section: "fees", labelKey: "nav.fees", module: "fees" },
    { section: "students", labelKey: "nav.students", module: "students" },
  ],
  teacher: [
    { section: null, labelKey: "nav.home" },
    { section: "attendance", labelKey: "nav.attendance", module: "attendance" },
    { section: "announcements", labelKey: "nav.announcements", module: "announcements" },
  ],
  parent: [
    { section: null, labelKey: "nav.home" },
    { section: "attendance", labelKey: "nav.attendance", module: "attendance" },
    { section: "fees", labelKey: "nav.fees", module: "fees" },
    { section: "announcements", labelKey: "nav.announcements", module: "announcements" },
  ],
};

export type NavItem = { section: string | null; href: string; labelKey: MessageKey };

/** Menu for a role, without modules that are off for the school. */
export function navFor(role: Role, enabled: ModuleKey[], apiMode = false): NavItem[] {
  const home = ROLE_HOME[role];
  return NAV[role]
    .filter((entry) => (!entry.module || enabled.includes(entry.module)) && (!entry.apiOnly || apiMode))
    .map((entry) => ({
      section: entry.section,
      href: entry.section ? `${home}/${entry.section}` : home,
      labelKey: entry.labelKey,
    }));
}
