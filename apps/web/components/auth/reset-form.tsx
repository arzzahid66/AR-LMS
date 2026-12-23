"use client";

import { useMemo } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { resetPassword } from "@/lib/auth/actions";
import { PASSWORD_MIN, resetPasswordSchema } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";

export function ResetForm({ token }: { token: string }) {
  const t = getT();
  const schema = useMemo(() => resetPasswordSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(resetPassword, schema);

  if (state.done) {
    return (
      <div className="mt-4 flex flex-col gap-3">
        <p role="status" className="rounded-md bg-success px-3 py-2 text-sm text-success-foreground">
          {t("auth.reset.done")}
        </p>
        <a href="/login" className="flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
          {t("auth.signIn")}
        </a>
      </div>
    );
  }

  const linkProblem = formError === t("auth.err.linkInvalid");
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="mt-4 flex flex-col gap-3">
      <FormAlert message={formError} />
      {linkProblem ? (
        <a href="/forgot-password" className="flex min-h-11 items-center justify-center text-sm underline underline-offset-4">
          {t("auth.reset.requestNew")}
        </a>
      ) : null}
      <input type="hidden" name="token" value={token} />
      <AuthInput
        name="new_password"
        type="password"
        label={t("auth.change.new")}
        autoComplete="new-password"
        hint={t("auth.change.hint", { min: String(PASSWORD_MIN) })}
        error={errors.new_password}
      />
      <AuthInput name="confirm_password" type="password" label={t("auth.change.confirm")} autoComplete="new-password" error={errors.confirm_password} />
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? t("auth.saving") : t("auth.change.submit")}
      </Button>
    </form>
  );
}
