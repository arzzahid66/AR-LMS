import { notFound } from "next/navigation";
import { ActionButton } from "@/components/school/action-button";
import { AssignRoleForm } from "@/components/school/assign-role-form";
import { LoadProblem, NoAccess, PageHeader, Pill } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { removeRole, setUserStatus } from "@/lib/school/actions";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { settingsUser } from "@/lib/school/access";
import { branchChoices, can } from "@/lib/school/permissions";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const t = getT();
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const me = await settingsUser(`/admin/settings/users/${id}`);
  if (!can(me.permissions, "users.view")) return <NoAccess />;
  const [user, roles, branches] = await Promise.all([
    scall((c) => c.GET("/api/v1/users/{user_id}", { params: { path: { user_id: id } }, cache: "no-store", signal: signal() })),
    can(me.permissions, "roles.view") ? scall((c) => c.GET("/api/v1/roles", { cache: "no-store", signal: signal() })) : null,
    can(me.permissions, "branches.view") ? scall((c) => c.GET("/api/v1/branches", { cache: "no-store", signal: signal() })) : null,
  ]);
  if (user.kind !== "ok") return <LoadProblem result={user} />;
  const u = user.data;
  const manage = can(me.permissions, "users.manage");
  const self = u.id === me.id;
  const roleName = new Map((roles?.kind === "ok" ? roles.data : []).map((r) => [r.id, r.name]));
  const allBranches = branches?.kind === "ok" ? branches.data : [];
  const branchName = new Map(allBranches.map((b) => [b.id, b.name]));
  const pickable = branchChoices(me.allowed_branch_ids, allBranches.filter((b) => b.is_active)).map((b) => ({ id: b.id, name: b.name }));
  const rolePick = roles?.kind === "ok" ? roles.data.map((r) => ({ id: r.id, name: r.name })) : [];
  const when = u.last_login_at ? new Date(u.last_login_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "";

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <PageHeader title={u.username} back={{ href: "/admin/settings/users", label: t("sch.users.title") }} />
      <Card className="flex flex-col gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          {u.status === "active" ? <Pill tone="good">{t("sch.badge.active")}</Pill> : <Pill tone="warn">{t("sch.badge.disabled")}</Pill>}
          {u.must_change_password ? <Pill tone="warn">{t("sch.users.mustChange")}</Pill> : null}
        </div>
        {u.email ? <p className="break-all">{u.email}</p> : null}
        {u.phone ? <p>{u.phone}</p> : null}
        <p className="text-muted-foreground">{u.last_login_at ? t("sch.users.lastLogin", { when }) : t("sch.users.neverLogin")}</p>
      </Card>

      <Card className="flex flex-col gap-3">
        <CardTitle>{t("sch.users.roles")}</CardTitle>
        {u.roles.length === 0 ? <p className="text-sm text-muted-foreground">{t("sch.users.noRoles")}</p> : null}
        <ul className="flex flex-col gap-3">
          {u.roles.map((a) => (
            <li key={a.id} className="flex flex-col gap-2 rounded-md border p-3">
              <p className="font-medium">{roleName.get(a.role_id) ?? a.role_key}</p>
              <p className="text-sm text-muted-foreground">
                {a.branch_id === null ? t("sch.allBranches") : (branchName.get(a.branch_id) ?? t("sch.oneBranch"))}
              </p>
              {manage && !self ? (
                <ActionButton action={removeRole} fields={{ user_id: u.id, assignment_id: a.id }} label={t("sch.users.remove")} confirm />
              ) : null}
            </li>
          ))}
        </ul>
        {manage && !self ? (
          rolePick.length > 0 ? (
            <AssignRoleForm userId={u.id} roles={rolePick} branches={pickable} allBranches={me.allowed_branch_ids === null} />
          ) : (
            <CardDescription>{t("sch.users.rolesNeedView")}</CardDescription>
          )
        ) : null}
      </Card>

      {manage ? (
        <Card className="flex flex-col gap-3">
          {self ? (
            <p className="text-sm text-muted-foreground">{t("sch.users.self")}</p>
          ) : (
            <>
              <CardDescription>{t("sch.users.disableHint")}</CardDescription>
              <ActionButton
                action={setUserStatus}
                fields={{ user_id: u.id, enable: u.status === "active" ? "0" : "1" }}
                label={u.status === "active" ? t("sch.users.disable") : t("sch.users.enable")}
                confirm={u.status === "active"}
              />
            </>
          )}
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground">{t("sch.viewOnly")}</p>
      )}
    </div>
  );
}
