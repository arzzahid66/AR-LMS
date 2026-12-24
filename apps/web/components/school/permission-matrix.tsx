"use client";

import { useActionState } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { SavedNote } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { initialAuthState } from "@/lib/auth/form-state";
import { getT } from "@/lib/i18n";
import { setRolePermissions } from "@/lib/school/actions";
import { extraPermissions, groupPermissions } from "@/lib/school/permissions";

/** View / Manage checkboxes per area, then one box for every other right. `readOnly` shows the same grid without a save button (admin role, no manage right). */
export function PermissionMatrix({ roleId, catalog, granted, readOnly }: { roleId: string; catalog: string[]; granted: string[]; readOnly: boolean }) {
  const t = getT();
  const [state, formAction, pending] = useActionState(setRolePermissions, initialAuthState);
  const rows = groupPermissions(catalog);
  const has = new Set(granted);
  const extras = extraPermissions(catalog);
  const unshown = granted.filter((key) => !catalog.includes(key)); // kept on save as they are
  const cell = (key: string | undefined, label: string) =>
    key ? (
      <label className="flex min-h-11 min-w-11 items-center justify-center" aria-label={label}>
        <input type="checkbox" name="perm" value={key} defaultChecked={has.has(key)} disabled={readOnly} className="size-5" />
      </label>
    ) : null;
  return (
    <Card>
      <form action={formAction} className="flex flex-col gap-3">
        <CardTitle>{t("sch.roles.permissions")}</CardTitle>
        <input type="hidden" name="role_id" value={roleId} />
        <table className="w-full text-sm">
          <thead>
            <tr className="text-start text-muted-foreground">
              <th scope="col" className="py-1 font-medium">
                {t("sch.roles.area")}
              </th>
              <th scope="col" className="px-1 text-center font-medium">
                {t("sch.perm.view")}
              </th>
              <th scope="col" className="px-1 text-center font-medium">
                {t("sch.perm.manage")}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const name = row.labelKey ? t(row.labelKey) : row.area;
              return (
                <tr key={row.area} className="border-t">
                  <th scope="row" className="py-1 pe-2 text-start font-medium">
                    {name}
                  </th>
                  <td className="text-center">{cell(row.view, `${name}: ${t("sch.perm.view")}`)}</td>
                  <td className="text-center">{cell(row.manage, `${name}: ${t("sch.perm.manage")}`)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {extras.length > 0 ? (
          <fieldset className="flex flex-col border-t pt-2">
            <legend className="text-sm font-medium text-muted-foreground">{t("sch.perm.other")}</legend>
            {extras.map((x) => (
              <label key={x.key} className="flex min-h-11 items-center gap-3 text-sm">
                <input type="checkbox" name="perm" value={x.key} defaultChecked={has.has(x.key)} disabled={readOnly} className="size-5 shrink-0" />
                <span className="min-w-0 break-words">
                  {x.areaKey ? t(x.areaKey) : x.area}: {x.actionKey ? t(x.actionKey) : x.action}
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {unshown.length > 0 ? (
          <p className="break-words text-sm text-muted-foreground">
            {t("sch.perm.unshown")} {unshown.join(", ")}
          </p>
        ) : null}
        {readOnly ? null : unshown.map((key) => <input key={key} type="hidden" name="perm" value={key} />)}
        {readOnly ? null : (
          <>
            <FormAlert message={state.error} />
            <SavedNote done={state.done} />
            <Button type="submit" disabled={pending}>
              {pending ? t("sch.saving") : t("sch.roles.savePerms")}
            </Button>
          </>
        )}
        {readOnly ? <CardDescription>{t("sch.viewOnly")}</CardDescription> : null}
      </form>
    </Card>
  );
}
