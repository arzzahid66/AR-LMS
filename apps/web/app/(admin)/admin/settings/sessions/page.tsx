import { LoadProblem, NoAccess, PageHeader, Pill, RowLink } from "@/components/school/bits";
import { SessionForm } from "@/components/school/forms";
import { getT } from "@/lib/i18n";
import { scall, signal } from "@/lib/school/api";
import { settingsUser } from "@/lib/school/access";
import { can } from "@/lib/school/permissions";

export default async function Page() {
  const t = getT();
  const me = await settingsUser("/admin/settings/sessions");
  if (!can(me.permissions, "sessions.view")) return <NoAccess />;
  const r = await scall((c) => c.GET("/api/v1/academic-sessions", { cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <LoadProblem result={r} />;
  const sessions = [...r.data].sort((a, b) => b.starts_on.localeCompare(a.starts_on));
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <PageHeader title={t("sch.sessions.title")} description={t("sch.sessions.desc")} back={{ href: "/admin/settings", label: t("sch.back") }} />
      {can(me.permissions, "sessions.manage") ? <SessionForm /> : null}
      {sessions.length === 0 ? <p className="text-sm">{t("sch.sessions.empty")}</p> : null}
      <ul className="flex flex-col gap-2">
        {sessions.map((s) => (
          <li key={s.id}>
            <RowLink href={`/admin/settings/sessions/${s.id}`}>
              <span className="flex items-center justify-between gap-2">
                <span className="min-w-0 break-words font-semibold">{s.name}</span>
                {s.is_current ? <Pill tone="good">{t("sch.badge.current")}</Pill> : null}
              </span>
              <span className="text-sm text-muted-foreground">{t("sch.sessions.range", { from: s.starts_on, to: s.ends_on })}</span>
            </RowLink>
          </li>
        ))}
      </ul>
    </div>
  );
}
