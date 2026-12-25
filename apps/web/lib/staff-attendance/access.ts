import "server-only";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { getT } from "@/lib/i18n";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";

export type BranchChoice = { id: string; name: string };

/** Staff attendance needs `staff.view` (teachers don't have it) and the attendance module. UI only; the API checks. */
export async function staffAccess(path: string) {
  const me = await settingsUser(path);
  const school = await getCurrentTenant();
  return { me, allowed: can(me.permissions, "staff.view") && enabledModules(school).includes("attendance") };
}

/** Branches to pick from. Without `branches.view` only the user's own branch ids are known. */
export async function staffBranches(me: { permissions: string[]; allowed_branch_ids: string[] | null }): Promise<BranchChoice[]> {
  const allowed = me.allowed_branch_ids;
  const r = can(me.permissions, "branches.view") ? await scall((c) => c.GET("/api/v1/branches", { cache: "no-store", signal: signal() })) : null;
  if (r?.kind === "ok") {
    return r.data
      .filter((b) => b.is_active && (allowed === null || allowed.includes(b.id)))
      .sort((a, b) => Number(b.is_main) - Number(a.is_main))
      .map((b) => ({ id: b.id, name: b.name }));
  }
  const t = getT();
  return (allowed ?? []).map((id, i) => ({ id, name: t("sta.branchN", { n: String(i + 1) }) }));
}

export const pickBranch = (branches: BranchChoice[], wanted: string | undefined) => branches.find((b) => b.id === wanted) ?? branches[0];
