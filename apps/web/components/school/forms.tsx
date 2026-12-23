"use client";

import { useEffect, useMemo, useRef } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { SavedNote } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { createBranch, createRole, createSession, renameRole, updateBranch, updateSession } from "@/lib/school/actions";
import { branchSchema, renameRoleSchema, roleSchema, sessionSchema } from "@/lib/school/schemas";

// Small create / edit forms for roles, branches and academic sessions. Browser check first (same zod rules),
// then the server action checks again and shows the API's refusal if there is one.

function useResetOnDone(done: boolean | undefined, reset: boolean) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (done && reset) ref.current?.reset();
  }, [done, reset]);
  return ref;
}

export function CreateRoleForm() {
  const t = getT();
  const schema = useMemo(() => roleSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(createRole, schema);
  return (
    <Card>
      <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
        <CardTitle>{t("sch.roles.new")}</CardTitle>
        <FormAlert message={formError} />
        <AuthInput name="name" id="cr-name" label={t("sch.roles.name")} defaultValue={state.values?.name} error={errors.name} hint={t("sch.roles.newHint")} autoComplete="off" />
        <Button type="submit" disabled={pending}>
          {pending ? t("sch.creating") : t("sch.create")}
        </Button>
      </form>
    </Card>
  );
}

export function RenameRoleForm({ roleId, name }: { roleId: string; name: string }) {
  const t = getT();
  const schema = useMemo(() => renameRoleSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(renameRole, schema);
  return (
    <Card>
      <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
        <CardTitle>{t("sch.roles.rename")}</CardTitle>
        <FormAlert message={formError} />
        <input type="hidden" name="role_id" value={roleId} />
        <AuthInput name="name" id="rn-name" label={t("sch.roles.name")} defaultValue={state.values?.name ?? name} error={errors.name} autoComplete="off" />
        <SavedNote done={state.done} />
        <Button type="submit" disabled={pending}>
          {pending ? t("sch.saving") : t("sch.save")}
        </Button>
      </form>
    </Card>
  );
}

/** Create (no `branch`) or edit one branch. */
export function BranchForm({ branch }: { branch?: { id: string; name: string; address: string | null } }) {
  const t = getT();
  const schema = useMemo(() => branchSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(branch ? updateBranch : createBranch, schema);
  const ref = useResetOnDone(state.done, !branch);
  const v = state.values ?? {};
  return (
    <Card>
      <form ref={ref} action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
        <CardTitle>{branch ? t("sch.branches.edit") : t("sch.branches.new")}</CardTitle>
        <FormAlert message={formError} />
        {branch ? <input type="hidden" name="branch_id" value={branch.id} /> : null}
        <AuthInput name="name" id="br-name" label={t("sch.branches.name")} defaultValue={v.name ?? branch?.name} error={errors.name} autoComplete="off" />
        <AuthInput name="address" id="br-address" label={t("sch.branches.address")} defaultValue={v.address ?? branch?.address ?? ""} error={errors.address} hint={t("sch.users.optional")} autoComplete="off" />
        <SavedNote done={state.done} />
        <Button type="submit" disabled={pending}>
          {pending ? (branch ? t("sch.saving") : t("sch.creating")) : branch ? t("sch.save") : t("sch.create")}
        </Button>
      </form>
    </Card>
  );
}

/** Create (no `session`) or edit one academic session. */
export function SessionForm({ session }: { session?: { id: string; name: string; starts_on: string; ends_on: string } }) {
  const t = getT();
  const schema = useMemo(() => sessionSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(session ? updateSession : createSession, schema);
  const ref = useResetOnDone(state.done, !session);
  const v = state.values ?? {};
  return (
    <Card>
      <form ref={ref} action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
        <CardTitle>{session ? t("sch.sessions.edit") : t("sch.sessions.new")}</CardTitle>
        <FormAlert message={formError} />
        {session ? <input type="hidden" name="session_id" value={session.id} /> : null}
        <AuthInput name="name" id="se-name" label={t("sch.sessions.name")} defaultValue={v.name ?? session?.name} error={errors.name} hint={t("sch.sessions.nameHint")} autoComplete="off" />
        <div className="grid gap-3 md:grid-cols-2">
          <AuthInput name="starts_on" id="se-start" type="date" label={t("sch.sessions.starts")} defaultValue={v.starts_on ?? session?.starts_on} error={errors.starts_on} />
          <AuthInput name="ends_on" id="se-end" type="date" label={t("sch.sessions.ends")} defaultValue={v.ends_on ?? session?.ends_on} error={errors.ends_on} />
        </div>
        {session ? null : (
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" name="is_current" className="size-5" />
            {t("sch.sessions.makeCurrent")}
          </label>
        )}
        <SavedNote done={state.done} />
        <Button type="submit" disabled={pending}>
          {pending ? (session ? t("sch.saving") : t("sch.creating")) : session ? t("sch.save") : t("sch.create")}
        </Button>
      </form>
    </Card>
  );
}
