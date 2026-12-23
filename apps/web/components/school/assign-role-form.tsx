"use client";

import { useActionState } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { initialAuthState } from "@/lib/auth/form-state";
import { getT } from "@/lib/i18n";
import { assignRole } from "@/lib/school/actions";

type Option = { id: string; name: string };

/** Give a user a role, at one branch or at all branches (only the branches this admin may use are offered). */
export function AssignRoleForm({ userId, roles, branches, allBranches }: { userId: string; roles: Option[]; branches: Option[]; allBranches: boolean }) {
  const t = getT();
  const [state, formAction, pending] = useActionState(assignRole, initialAuthState);
  return (
    <form action={formAction} className="flex flex-col gap-3 border-t pt-3">
      <p className="text-sm font-semibold">{t("sch.users.addRole")}</p>
      <input type="hidden" name="user_id" value={userId} />
      <FormField id={`ar-role-${userId}`} label={t("sch.users.role")}>
        <select name="role_id" required className={fieldClass} {...fieldAria(`ar-role-${userId}`)}>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </FormField>
      <FormField id={`ar-branch-${userId}`} label={t("sch.users.branch")}>
        <select name="branch_id" className={fieldClass} {...fieldAria(`ar-branch-${userId}`)}>
          {allBranches ? <option value="">{t("sch.allBranches")}</option> : null}
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </FormField>
      <FormAlert message={state.error} />
      <Button type="submit" disabled={pending}>
        {pending ? t("sch.saving") : t("sch.users.addRoleBtn")}
      </Button>
    </form>
  );
}
