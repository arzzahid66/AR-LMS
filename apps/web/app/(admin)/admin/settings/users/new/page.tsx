import { NewUserForm } from "@/components/school/new-user-form";
import { NoAccess, PageHeader } from "@/components/school/bits";
import { getT } from "@/lib/i18n";
import { scall, signal } from "@/lib/school/api";
import { settingsUser } from "@/lib/school/access";
import { branchChoices, can } from "@/lib/school/permissions";

export default async function Page() {
  const t = getT();
  const me = await settingsUser("/admin/settings/users/new");
  if (!can(me.permissions, "users.manage")) return <NoAccess />;
  // Pickers are optional: without roles.view / branches.view the user is created without a role.
  const [roles, branches] = await Promise.all([
    can(me.permissions, "roles.view") ? scall((c) => c.GET("/api/v1/roles", { cache: "no-store", signal: signal() })) : null,
    can(me.permissions, "branches.view") ? scall((c) => c.GET("/api/v1/branches", { cache: "no-store", signal: signal() })) : null,
  ]);
  const roleList = roles?.kind === "ok" ? roles.data.map((r) => ({ id: r.id, name: r.name })) : [];
  const branchList = branches?.kind === "ok" ? branchChoices(me.allowed_branch_ids, branches.data.filter((b) => b.is_active)).map((b) => ({ id: b.id, name: b.name })) : [];
  return (
    <>
      <PageHeader title={t("sch.users.add")} back={{ href: "/admin/settings/users", label: t("sch.users.title") }} />
      <NewUserForm roles={roleList} branches={branchList} allBranches={me.allowed_branch_ids === null} />
    </>
  );
}
