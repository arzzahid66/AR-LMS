import { notFound } from "next/navigation";
import { ActionButton } from "@/components/school/action-button";
import { LoadProblem, NoAccess, PageHeader, Pill } from "@/components/school/bits";
import { RenameRoleForm } from "@/components/school/forms";
import { PermissionMatrix } from "@/components/school/permission-matrix";
import { Card, CardDescription } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { deleteRole } from "@/lib/school/actions";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { settingsUser } from "@/lib/school/access";
import { can } from "@/lib/school/permissions";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const t = getT();
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const me = await settingsUser(`/admin/settings/roles/${id}`);
  if (!can(me.permissions, "roles.view")) return <NoAccess />;
  const [role, catalog] = await Promise.all([
    scall((c) => c.GET("/api/v1/roles/{role_id}", { params: { path: { role_id: id } }, cache: "no-store", signal: signal() })),
    scall((c) => c.GET("/api/v1/permissions", { cache: "no-store", signal: signal() })),
  ]);
  if (role.kind !== "ok") return <LoadProblem result={role} />;
  if (catalog.kind !== "ok") return <LoadProblem result={catalog} />;
  const r = role.data;
  const manage = can(me.permissions, "roles.manage");
  const isAdmin = r.is_system && r.key === "admin";
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <PageHeader title={r.name} back={{ href: "/admin/settings/roles", label: t("sch.roles.title") }} />
      <div>
        <Pill>{r.is_system ? t("sch.badge.system") : t("sch.badge.custom")}</Pill>
      </div>
      {r.is_system ? <p className="text-sm text-muted-foreground">{isAdmin ? t("sch.roles.adminNote") : t("sch.roles.systemNote")}</p> : null}
      {manage && !r.is_system ? <RenameRoleForm roleId={r.id} name={r.name} /> : null}
      <PermissionMatrix roleId={r.id} catalog={catalog.data} granted={r.permissions} readOnly={!manage || isAdmin} />
      {manage && !r.is_system ? (
        <Card className="flex flex-col gap-3">
          <CardDescription>{t("sch.roles.deleteHint")}</CardDescription>
          <ActionButton action={deleteRole} fields={{ role_id: r.id }} label={t("sch.roles.delete")} confirm />
        </Card>
      ) : null}
    </div>
  );
}
