import { LoadProblem, NoAccess, PageHeader, Pill, RowLink } from "@/components/school/bits";
import { BranchForm } from "@/components/school/forms";
import { getT } from "@/lib/i18n";
import { scall, signal } from "@/lib/school/api";
import { settingsUser } from "@/lib/school/access";
import { can } from "@/lib/school/permissions";

export default async function Page() {
  const t = getT();
  const me = await settingsUser("/admin/settings/branches");
  if (!can(me.permissions, "branches.view")) return <NoAccess />;
  const r = await scall((c) => c.GET("/api/v1/branches", { cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <LoadProblem result={r} />;
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <PageHeader title={t("sch.branches.title")} description={t("sch.branches.desc")} back={{ href: "/admin/settings", label: t("sch.back") }} />
      {can(me.permissions, "branches.manage") && me.allowed_branch_ids === null ? <BranchForm /> : null}
      {r.data.length === 0 ? <p className="text-sm">{t("sch.branches.empty")}</p> : null}
      <ul className="flex flex-col gap-2">
        {r.data.map((b) => (
          <li key={b.id}>
            <RowLink href={`/admin/settings/branches/${b.id}`}>
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words font-semibold">{b.name}</span>
                <span className="flex gap-1">
                  {b.is_main ? <Pill>{t("sch.badge.main")}</Pill> : null}
                  {b.is_active ? null : <Pill tone="warn">{t("sch.badge.inactive")}</Pill>}
                </span>
              </span>
              {b.address ? <span className="text-sm text-muted-foreground">{b.address}</span> : null}
            </RowLink>
          </li>
        ))}
      </ul>
    </div>
  );
}
