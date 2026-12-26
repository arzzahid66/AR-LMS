import { ParentAlerts } from "@/components/parent/api-alerts";
import { SignOutForm } from "@/components/sign-out-form";
import { PageHeader } from "@/components/school/bits";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { logout } from "@/lib/auth/actions";
import { sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { parentUser } from "@/lib/parent/data";

export async function ApiParentMorePage() {
  const t = getT();
  const me = await parentUser("/parent/more");
  return (
    <div className="flex max-w-md flex-col gap-4">
      <PageHeader title={t("pp.more")} />
      <ParentAlerts />
      <Card className="flex flex-col gap-3">
        <p className="break-all text-sm">{t("auth.home.signedInAs", { username: me.username })}</p>
        {/* Plain <a>: the password page has its own layout. */}
        <a href="/change-password" className={buttonVariants({ variant: "outline" })}>
          {t("auth.home.changePassword")}
        </a>
        <SignOutForm action={logout} owner={await sessionOwner(me.id)}>
          <Button type="submit" variant="outline" className="w-full">
            {t("shell.signOut")}
          </Button>
        </SignOutForm>
      </Card>
    </div>
  );
}
