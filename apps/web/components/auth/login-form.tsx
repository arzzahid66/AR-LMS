"use client";

import { useEffect, useMemo, useState } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { login } from "@/lib/auth/actions";
import { loginSchema } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";
import { currentEndpoint } from "@/lib/parent/push";

export function LoginForm() {
  const t = getT();
  const schema = useMemo(() => loginSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(login, schema);
  // Alerts another login turned on for this phone stop when someone else signs in (M3).
  const [endpoint, setEndpoint] = useState("");
  useEffect(() => {
    void currentEndpoint().then((value) => setEndpoint(value ?? ""));
  }, []);

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="mt-4 flex flex-col gap-3">
      <FormAlert message={formError} />
      <input type="hidden" name="push_endpoint" value={endpoint} readOnly />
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
      <AuthInput name="password" type="password" label={t("auth.password")} autoComplete="current-password" error={errors.password} />
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? t("auth.signingIn") : t("auth.signIn")}
      </Button>
      <a href="/forgot-password" className="flex min-h-11 items-center justify-center text-sm underline underline-offset-4">
        {t("auth.forgotLink")}
      </a>
    </form>
  );
}
