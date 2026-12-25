import { ApiChildren } from "@/components/parent/api-parent-home";
import { SignOutForm } from "@/components/sign-out-form";
import { LoadProblem, PageHeader } from "@/components/school/bits";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { logout } from "@/lib/auth/actions";
import { sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { getChildren, parentUser } from "@/lib/parent/data";

export async function ApiParentHomePage() {
  const t = getT();
  await parentUser("/parent");
  const result = await getChildren();
  if (result.kind === "forbidden") return null; // the layout says the app is not available
  if (result.kind !== "ok") return <LoadProblem result={result} />;
  return (
    <>
      <h1 className="sr-only">{t("pp.home")}</h1>
      <ApiChildren items={result.data} />
    </>
  );
}

export async function ApiParentMorePage() {
  const t = getT();
  const me = await parentUser("/parent/more");
  return (
    <div className="flex max-w-md flex-col gap-4">
      <PageHeader title={t("pp.more")} />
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
