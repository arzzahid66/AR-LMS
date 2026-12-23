"use client";

import { useMemo } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { changePassword } from "@/lib/auth/actions";
import { PASSWORD_MIN, changePasswordSchema } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";

export function ChangePasswordForm({ username }: { username: string }) {
  const t = getT();
  const schema = useMemo(() => changePasswordSchema(t, username), [t, username]);
  const { formAction, pending, onSubmit, errors, formError } = useAuthForm(changePassword, schema);

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="mt-4 flex flex-col gap-3">
      <FormAlert message={formError} />
      {/* Lets password managers save the new password under the right account. */}
      <input type="text" name="username" value={username} autoComplete="username" readOnly hidden />
      <AuthInput name="current_password" type="password" label={t("auth.change.current")} autoComplete="current-password" error={errors.current_password} />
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
