import type { CSSProperties, ReactNode } from "react";
import { NavLinks } from "@/components/nav-links";
import { PoweredBy } from "@/components/powered-by";
import { SignOutForm } from "@/components/sign-out-form";
import { Button } from "@/components/ui/button";
import { signOut } from "@/lib/auth-actions";
import { getT } from "@/lib/i18n";
import { navFor } from "@/lib/nav";
import type { Role } from "@/lib/roles";
import { enabledModules, isApiMode, type ShellTenant } from "@/lib/tenant";

// Platform console uses neutral colours, never a school's brand.
const NEUTRAL_THEME = { "--primary": "#171717", "--primary-foreground": "#ffffff" } as CSSProperties;

/** Header + role menu (sidebar on desktop, scrollable row on phones). `school` null = platform console. */
export function AppShell({
  role,
  school,
  admin,
  signOutAction,
  owner,
  menu,
  keepParam,
  children,
}: {
  /** API-mode school area: a menu built from the user's permissions instead of the role menu. */
  menu?: { href: string; label: string }[];
  /** Carried from the address bar into every menu link (the parent's chosen child). */
  keepParam?: string;
  role: Role;
  school: ShellTenant | null;
  /** API-mode platform console: the signed-in super admin's email (sign out uses the platform action). */
  admin?: string;
  /** Sign-out action override (the console passes the platform one, so school pages never bundle it). */
  signOutAction?: () => Promise<void>;
  /** API-mode school areas: see SignOutForm. */
  owner?: string;
  children: ReactNode;
}) {
  const t = getT();
  const items =
    menu ??
    navFor(role, school ? enabledModules(school) : [], isApiMode()).map((item) => ({
      href: item.href,
      label: t(item.labelKey),
    }));
  const title = school ? school.tenant.name : t("shell.platformConsole");

  return (
    <div className="flex min-h-dvh flex-col" style={school ? undefined : NEUTRAL_THEME}>
      <header className="flex h-14 items-center gap-3 bg-primary px-4 text-primary-foreground print:hidden">
        {school?.branding.logo_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- small school logo from branding
          <img src={school.branding.logo_url} alt="" width={32} height={32} className="size-8 shrink-0 rounded-md" />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold leading-tight">{title}</p>
          <p className="truncate text-xs opacity-90">{admin ?? t("shell.signedInAs", { role: t(`role.${role}`) })}</p>
        </div>
        <SignOutForm action={signOutAction ?? signOut} owner={owner}>
          <Button type="submit" variant="ghost" className="px-3 text-primary-foreground hover:bg-white/15">
            {t("shell.signOut")}
          </Button>
        </SignOutForm>
      </header>

      {items.length > 0 ? (
        <div className="border-b md:hidden print:hidden">
          <NavLinks items={items} label={t("nav.menu")} keepParam={keepParam} />
        </div>
      ) : null}

      <div className="flex flex-1">
        {items.length > 0 ? (
          <aside className="hidden w-60 shrink-0 border-e p-3 md:block print:hidden">
            <NavLinks items={items} label={t("nav.menu")} keepParam={keepParam} vertical />
          </aside>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <main className="flex-1 p-4 md:p-6">{children}</main>
          {school?.branding.show_powered_by ? <PoweredBy /> : null}
        </div>
      </div>
    </div>
  );
}
