"use client";

import { useMemo } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { forgotPassword } from "@/lib/auth/actions";
import { forgotSchema } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";

export function ForgotForm() {
  const t = getT();
  const schema = useMemo(() => forgotSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(forgotPassword, schema);

  if (state.done) {
    // Same message whether or not the account exists (no user enumeration).
    return (
      <div className="mt-4 flex flex-col gap-3">
        <p role="status" className="rounded-md bg-success px-3 py-2 text-sm text-success-foreground">
          {t("auth.forgot.sent")}
        </p>
        <a href="/login" className="flex min-h-11 items-center justify-center text-sm underline underline-offset-4">
          {t("auth.backToLogin")}
        </a>
      </div>
    );
  }

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="mt-4 flex flex-col gap-3">
      <FormAlert message={formError} />
      <AuthInput
        name="username"
        label={t("auth.username")}
        autoComplete="username"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        defaultValue={state.values?.username}
        error={errors.username}
      />
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? t("auth.sending") : t("auth.forgot.submit")}
      </Button>
      <a href="/login" className="flex min-h-11 items-center justify-center text-sm underline underline-offset-4">
        {t("auth.backToLogin")}
      </a>
    </form>
  );
}
