"use client";

import { useMemo } from "react";
import Link from "next/link";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { CopyButton } from "@/components/platform/copy-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { getT } from "@/lib/i18n";
import { createUser } from "@/lib/school/actions";
import { userSchema } from "@/lib/school/schemas";

type Option = { id: string; name: string };

/** Create a user. On success the temporary password is shown once (we never keep it). */
export function NewUserForm({ roles, branches, allBranches }: { roles: Option[]; branches: Option[]; allBranches: boolean }) {
  const t = getT();
  const schema = useMemo(() => userSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(createUser, schema);
  const v = state.values ?? {};

  if (state.done && state.data) {
    const d = state.data;
    return (
      <Card role="status">
        <CardTitle>{t("sch.users.createdTitle", { name: d.username })}</CardTitle>
        <CardDescription>{t("sch.users.once")}</CardDescription>
        <div className="mt-4">
          <p className="text-sm text-muted-foreground">{t("sch.users.password")}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <code className="rounded-md border bg-muted px-3 py-2 font-mono text-base break-all" data-testid="temp-password">
              {d.temporary_password}
            </code>
            <CopyButton value={d.temporary_password} label={t("sch.users.copyPassword")} />
          </div>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">{t("sch.users.mustChangeNote", { name: d.username })}</p>
        {d.roleError ? <FormAlert message={t("sch.users.roleFailed", { detail: d.roleError })} /> : null}
        <div className="mt-4 flex flex-col gap-2 md:flex-row">
          <Link href={`/admin/settings/users/${d.id}`} className={buttonVariants()}>
            {t("sch.users.openUser")}
          </Link>
          <Link href="/admin/settings/users" className={buttonVariants({ variant: "outline" })}>
            {t("sch.users.title")}
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex max-w-xl flex-col gap-4">
      <FormAlert message={formError} />
      <Card className="flex flex-col gap-3">
        <AuthInput name="username" label={t("auth.username")} defaultValue={v.username} error={errors.username} autoCapitalize="none" spellCheck={false} autoComplete="off" />
        <AuthInput name="email" type="email" label={t("sch.users.email")} defaultValue={v.email} error={errors.email} hint={t("sch.users.optional")} autoComplete="off" />
        <AuthInput name="phone" type="tel" label={t("sch.users.phone")} defaultValue={v.phone} error={errors.phone} hint={t("sch.users.optional")} autoComplete="off" />
        {roles.length > 0 ? (
          <>
            <FormField id="nu-role" label={t("sch.users.role")} error={errors.role_id} hint={t("sch.users.roleHint")}>
              <select key={v.role_id ?? ""} name="role_id" defaultValue={v.role_id ?? ""} className={fieldClass} {...fieldAria("nu-role", errors.role_id)}>
                <option value="">{t("sch.users.noRole")}</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField id="nu-branch" label={t("sch.users.branch")} error={errors.branch_id}>
              <select key={v.branch_id ?? ""} name="branch_id" defaultValue={v.branch_id ?? ""} className={fieldClass} {...fieldAria("nu-branch", errors.branch_id)}>
                {allBranches ? <option value="">{t("sch.allBranches")}</option> : null}
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </FormField>
          </>
        ) : null}
      </Card>
      <div className="flex flex-col gap-2 md:flex-row">
        <Button type="submit" disabled={pending}>
          {pending ? t("sch.creating") : t("sch.users.create")}
        </Button>
        <Link href="/admin/settings/users" className={buttonVariants({ variant: "outline" })}>
          {t("common.cancel")}
        </Link>
      </div>
    </form>
  );
}
