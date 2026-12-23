"use client";

import { useMemo } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { getT } from "@/lib/i18n";
import { platformCancelLogin, platformLogin, platformTotp } from "@/lib/platform/actions";
import { loginSchema, totpSchema } from "@/lib/platform/schemas";

export function PlatformLoginForm() {
  const t = getT();
  const schema = useMemo(() => loginSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(platformLogin, schema);
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="mt-4 flex flex-col gap-3">
      <FormAlert message={formError} />
      <AuthInput
        name="email"
        type="email"
        label={t("platform.login.email")}
        autoComplete="username"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        defaultValue={state.values?.email}
        error={errors.email}
      />
      <AuthInput name="password" type="password" label={t("auth.password")} autoComplete="current-password" error={errors.password} />
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? t("auth.signingIn") : t("platform.login.next")}
      </Button>
    </form>
  );
}

export function PlatformTotpForm() {
  const t = getT();
  const schema = useMemo(() => totpSchema(t), [t]);
  const { formAction, pending, onSubmit, errors, formError } = useAuthForm(platformTotp, schema);
  return (
    <div className="mt-4 flex flex-col gap-3">
      <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
        <FormAlert message={formError} />
        <AuthInput
          name="code"
          label={t("platform.login.code")}
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={6}
          autoComplete="one-time-code"
          autoFocus
          error={errors.code}
        />
        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? t("auth.signingIn") : t("auth.signIn")}
        </Button>
      </form>
      <form action={platformCancelLogin}>
        <Button type="submit" variant="ghost" className="w-full">
          {t("platform.login.back")}
        </Button>
      </form>
    </div>
  );
}
