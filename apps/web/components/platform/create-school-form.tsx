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
import { createSchool } from "@/lib/platform/actions";
import { createSchoolSchema } from "@/lib/platform/schemas";

/** Onboard a school. On success the first admin's temporary password is shown once (the API never returns it again). */
export function CreateSchoolForm({ plans }: { plans: { id: string; name: string }[] }) {
  const t = getT();
  const schema = useMemo(() => createSchoolSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(createSchool, schema);
  const v = state.values ?? {};

  if (state.done && state.data) {
    const d = state.data;
    return (
      <Card role="status">
        <CardTitle>{t("platform.created.title", { name: d.name })}</CardTitle>
        <CardDescription>{t("platform.created.once")}</CardDescription>
        <dl className="mt-4 flex flex-col gap-3 text-sm">
          {d.host ? <Row label={t("platform.created.host")} value={d.host} /> : null}
          <Row label={t("platform.created.username")} value={d.admin_username} />
          <div>
            <dt className="text-muted-foreground">{t("platform.created.password")}</dt>
            <dd className="mt-1 flex flex-wrap items-center gap-2">
              <code className="rounded-md border bg-muted px-3 py-2 font-mono text-base break-all" data-testid="temp-password">
                {d.temporary_password}
              </code>
              <CopyButton value={d.temporary_password} label={t("platform.created.copyPassword")} />
            </dd>
          </div>
        </dl>
        <p className="mt-3 text-sm text-muted-foreground">{t("platform.created.mustChange")}</p>
        <div className="mt-4 flex flex-col gap-2 md:flex-row">
          <Link href={`/platform/schools/${d.school_id}`} className={buttonVariants()}>
            {t("platform.created.open")}
          </Link>
          <Link href="/platform/schools" className={buttonVariants({ variant: "outline" })}>
            {t("school.back")}
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <FormAlert message={formError} />
      <Card className="flex flex-col gap-3">
        <CardTitle>{t("platform.form.school")}</CardTitle>
        <AuthInput name="name" label={t("platform.form.name")} defaultValue={v.name} error={errors.name} autoComplete="off" />
        <AuthInput name="short_name" label={t("platform.form.shortName")} defaultValue={v.short_name} error={errors.short_name} hint={t("platform.form.shortNameHint")} autoComplete="off" />
        <AuthInput name="slug" label={t("platform.form.slug")} defaultValue={v.slug} error={errors.slug} hint={t("platform.form.slugHint")} autoCapitalize="none" spellCheck={false} autoComplete="off" />
        <AuthInput name="host" label={t("platform.form.host")} defaultValue={v.host} error={errors.host} hint={t("platform.form.hostHint")} autoCapitalize="none" spellCheck={false} autoComplete="off" />
        <div className="grid gap-3 md:grid-cols-2">
          <FormField id="cs-status" label={t("schools.col.status")} error={errors.status}>
            <select key={v.status ?? "trial"} name="status" defaultValue={v.status ?? "trial"} className={fieldClass} {...fieldAria("cs-status", errors.status)}>
              <option value="trial">{t("status.trial")}</option>
              <option value="active">{t("status.active")}</option>
            </select>
          </FormField>
          <FormField id="cs-plan" label={t("platform.plan")} error={errors.plan_id} hint={t("platform.form.planHint")}>
            <select key={v.plan_id ?? ""} name="plan_id" defaultValue={v.plan_id ?? ""} className={fieldClass} {...fieldAria("cs-plan", errors.plan_id)}>
              <option value="">{t("platform.form.noPlan")}</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </FormField>
        </div>
      </Card>

      <Card className="flex flex-col gap-3">
        <CardTitle>{t("school.branding")}</CardTitle>
        <div className="grid grid-cols-2 gap-3">
          <AuthInput name="primary_color" label={t("platform.form.color")} defaultValue={v.primary_color ?? "#1d4ed8"} error={errors.primary_color} />
          <AuthInput name="primary_foreground_color" label={t("platform.form.textColor")} defaultValue={v.primary_foreground_color ?? "#ffffff"} error={errors.primary_foreground_color} />
        </div>
        <p className="text-xs text-muted-foreground">{t("platform.form.logoLater")}</p>
      </Card>

      <Card className="flex flex-col gap-3">
        <CardTitle>{t("platform.form.firstAdmin")}</CardTitle>
        <AuthInput name="admin_username" label={t("auth.username")} defaultValue={v.admin_username ?? "admin"} error={errors.admin_username} autoCapitalize="none" spellCheck={false} autoComplete="off" />
        <AuthInput name="admin_email" type="email" label={t("platform.form.adminEmail")} defaultValue={v.admin_email} error={errors.admin_email} hint={t("platform.form.optional")} autoComplete="off" />
      </Card>

      <div className="flex flex-col gap-2 md:flex-row">
        <Button type="submit" disabled={pending}>
          {pending ? t("platform.creating") : t("platform.form.create")}
        </Button>
        <Link href="/platform/schools" className={buttonVariants({ variant: "outline" })}>
          {t("common.cancel")}
        </Link>
      </div>
    </form>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-semibold break-all">{value}</dd>
    </div>
  );
}
