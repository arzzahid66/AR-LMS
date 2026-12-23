import { redirect } from "next/navigation";
import { AuthPage } from "@/components/auth/auth-page";
import { LoginForm } from "@/components/auth/login-form";
import { PoweredBy } from "@/components/powered-by";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { signIn } from "@/lib/auth-actions";
import { getT } from "@/lib/i18n";
import type { Role } from "@/lib/roles";
import { getSession } from "@/lib/auth/api";
import { getCurrentTenant, isApiMode, type ShellTenant } from "@/lib/tenant";
import { mockTenants } from "@/mocks/tenants";

const SCHOOL_ROLES: Role[] = ["admin", "accountant", "teacher", "parent"];

export default async function LoginPage() {
  const t = getT();
  const school = await getCurrentTenant();
  if (isApiMode()) return <ApiLogin school={school} />;
  const { tenant, branding } = school;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 p-4">
      <div className="flex flex-col items-center gap-3 text-center">
        {branding.logo_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- school logo from branding
          <img src={branding.logo_url} alt="" width={72} height={72} className="size-18 rounded-xl" />
        ) : null}
        <h1 className="text-xl font-semibold">{tenant.name}</h1>
      </div>

      <Card>
        <CardTitle>{t("login.title")}</CardTitle>
        <CardDescription>{t("login.prototypeNotice")}</CardDescription>
        <form action={signIn} className="mt-4 flex flex-col gap-2">
          <p className="text-sm font-medium">{t("login.chooseRole")}</p>
          {SCHOOL_ROLES.map((role) => (
            <Button key={role} type="submit" name="role" value={role} className="w-full">
              {t(`role.${role}`)}
            </Button>
          ))}
        </form>
      </Card>

      {/* Prototype-only helpers below: a real school portal never lists other schools or our console. */}
      <Card className="border-dashed">
        <p className="text-sm font-medium">{t("login.switchSchool")}</p>
        <ul className="mt-2 flex flex-col gap-1">
          {mockTenants.map((s) => (
            <li key={s.tenant.slug}>
              {/* Plain <a> on purpose: a full page load picks up the new school's branding (a client-side
                  Link keeps the old page). It also means Next never prefetches it (see proxy.ts). */}
              <a
                href={`/login?school=${s.tenant.slug}`}
                aria-current={s.tenant.slug === tenant.slug ? "true" : undefined}
                className="flex min-h-11 items-center rounded-md px-3 text-sm hover:bg-muted aria-[current]:font-semibold"
              >
                {s.tenant.name}
              </a>
            </li>
          ))}
        </ul>
        <form action={signIn} className="mt-3 border-t pt-3">
          <p className="mb-2 text-sm font-medium">{t("login.platformHeading")}</p>
          <Button type="submit" name="role" value="super_admin" variant="outline" className="w-full">
            {t("role.super_admin")}
          </Button>
        </form>
      </Card>

      {branding.show_powered_by ? <PoweredBy /> : null}
    </main>
  );
}

// API mode (M1): username + password against the school's API. Already signed in: go on.
async function ApiLogin({ school }: { school: ShellTenant }) {
  const t = getT();
  const session = await getSession();
  if (session.kind === "user") redirect(session.me.must_change_password ? "/change-password" : "/home");
  return (
    <AuthPage school={school} title={t("login.title")} footer={<SchoolSwitcher current={school.tenant.slug} />}>
      <LoginForm />
    </AuthPage>
  );
}

/** Dev/prototype only: a real school portal never lists other schools (removed in the deploy slice, C2). */
function SchoolSwitcher({ current }: { current: string }) {
  const t = getT();
  return (
    <Card className="border-dashed">
      <p className="text-sm font-medium">{t("login.switchSchool")}</p>
      <ul className="mt-2 flex flex-col gap-1">
        {mockTenants.map((s) => (
          <li key={s.tenant.slug}>
            {/* Plain <a>: a full page load picks up the new school (see proxy.ts). */}
            <a
              href={`/login?school=${s.tenant.slug}`}
              aria-current={s.tenant.slug === current ? "true" : undefined}
              className="flex min-h-11 items-center rounded-md px-3 text-sm hover:bg-muted aria-[current]:font-semibold"
            >
              {s.tenant.name}
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}
