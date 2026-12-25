import { Suspense } from "react";
import { FeeCheckNotice } from "@/components/fee-desk/check";
import { SignOutForm } from "@/components/sign-out-form";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PoweredBy } from "@/components/powered-by";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser, sessionOwner } from "@/lib/auth/api";
import { logout } from "@/lib/auth/actions";
import { getT } from "@/lib/i18n";
import { isParentOnly } from "@/lib/parent/rules";
import { attendanceHref, settingsItems } from "@/lib/school/permissions";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

// API mode (M1 slice 1): the signed-in landing page, from GET /auth/me. Role areas come in slice 2.
export default async function HomePage() {
  if (!isApiMode()) notFound();
  const t = getT();
  const { tenant, branding } = await getCurrentTenant();
  const me = await requireUser("/home");
  if (isParentOnly(me.roles)) redirect("/parent");
  const attendance = attendanceHref(me.permissions);

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 items-center gap-3 bg-primary px-4 text-primary-foreground">
        {branding.logo_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- small school logo from branding
          <img src={branding.logo_url} alt="" width={32} height={32} className="size-8 shrink-0 rounded-md" />
        ) : null}
        <p className="min-w-0 flex-1 truncate text-base font-semibold">{tenant.name}</p>
        <SignOutForm action={logout} owner={await sessionOwner(me.id)}>
          <Button type="submit" variant="ghost" className="px-3 text-primary-foreground hover:bg-white/15">
            {t("shell.signOut")}
          </Button>
        </SignOutForm>
      </header>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-4 p-4">
        <h1 className="text-lg font-semibold">{t("auth.home.title")}</h1>
        <Card>
          <CardTitle>{t("auth.home.signedInAs", { username: me.username })}</CardTitle>
          <CardDescription>{t("auth.home.menusSoon")}</CardDescription>
          {attendance ? (
            <Link href={attendance} className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90">
              {t("nav.attendance")}
            </Link>
          ) : null}
          {me.permissions.includes("fees.view") ? (
            <Link href="/admin/fees" className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90">
              {t("nav.fees")}
            </Link>
          ) : null}
          {settingsItems(me.permissions).length > 0 ? (
            <Link
              href="/admin/settings"
              className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90"
            >
              {t("sch.home.settings")}
            </Link>
          ) : null}
          <a
            href="/change-password"
            className="mt-4 flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-medium hover:bg-muted"
          >
            {t("auth.home.changePassword")}
          </a>
        </Card>
        {/* Under the buttons, so that arriving late it moves none of them. */}
        {me.permissions.includes("fees.view") ? (
          <Suspense fallback={null}>
            <FeeCheckNotice />
          </Suspense>
        ) : null}
      </main>
      {branding.show_powered_by ? <PoweredBy /> : null}
    </div>
  );
}
