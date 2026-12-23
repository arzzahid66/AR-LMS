import { redirect } from "next/navigation";
import { PlatformLoginForm, PlatformTotpForm } from "@/components/platform/login-forms";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { PLATFORM_CHALLENGE_COOKIE } from "@/lib/platform/cookies";
import { getAdminSession, readCookie } from "@/lib/platform/api";
import { isApiMode } from "@/lib/tenant";

// Super Admin sign in: step 1 email + password, step 2 the 6-digit code from the authenticator app.
// Mock mode keeps the prototype role button on /login, so this page does not exist there.
export default async function PlatformLoginPage({ searchParams }: { searchParams: Promise<{ expired?: string; step?: string }> }) {
  if (!isApiMode()) redirect("/login");
  const t = getT();
  const { expired, step } = await searchParams;
  const session = await getAdminSession();
  if (session.kind === "admin") redirect("/platform");

  const needCode = Boolean(await readCookie(PLATFORM_CHALLENGE_COOKIE));
  const notice = expired ? t("platform.login.expired") : step === "expired" ? t("platform.login.stepExpired") : session.kind === "unavailable" ? t("platform.err.unavailable") : null;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 p-4">
      <h1 className="text-center text-xl font-semibold">{t("shell.platformConsole")}</h1>
      <Card>
        <CardTitle>{needCode ? t("platform.login.codeTitle") : t("platform.login.title")}</CardTitle>
        <CardDescription>{needCode ? t("platform.login.codeHint") : t("platform.login.hint")}</CardDescription>
        {notice ? (
          <p role="status" className="mt-3 rounded-md border bg-muted px-3 py-2 text-sm">
            {notice}
          </p>
        ) : null}
        {needCode ? <PlatformTotpForm /> : <PlatformLoginForm />}
      </Card>
    </main>
  );
}
