import { notFound } from "next/navigation";
import { AuthPage } from "@/components/auth/auth-page";
import { ForgotForm } from "@/components/auth/forgot-form";
import { getT } from "@/lib/i18n";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function ForgotPasswordPage() {
  if (!isApiMode()) notFound(); // mock mode has no passwords
  const t = getT();
  return (
    <AuthPage school={await getCurrentTenant()} title={t("auth.forgot.title")} description={t("auth.forgot.body")}>
      <ForgotForm />
    </AuthPage>
  );
}
