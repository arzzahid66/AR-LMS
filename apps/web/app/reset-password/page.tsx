import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AuthPage } from "@/components/auth/auth-page";
import { FormAlert } from "@/components/auth/form-bits";
import { ResetForm } from "@/components/auth/reset-form";
import { getT } from "@/lib/i18n";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

// The reset token is in the URL (?token=): never send it on as a Referer to other sites.
export const metadata: Metadata = { referrer: "no-referrer" };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  if (!isApiMode()) notFound();
  const t = getT();
  const { token } = await searchParams;
  const value = typeof token === "string" ? token : "";

  return (
    <AuthPage school={await getCurrentTenant()} title={t("auth.reset.title")}>
      {value ? (
        <ResetForm token={value} />
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          <FormAlert message={t("auth.err.linkInvalid")} />
          <a href="/forgot-password" className="flex min-h-11 items-center justify-center text-sm underline underline-offset-4">
            {t("auth.reset.requestNew")}
          </a>
        </div>
      )}
    </AuthPage>
  );
}
