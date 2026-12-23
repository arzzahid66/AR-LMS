import { notFound } from "next/navigation";
import { ActionButton } from "@/components/school/action-button";
import { LoadProblem, NoAccess, PageHeader, Pill } from "@/components/school/bits";
import { SessionForm } from "@/components/school/forms";
import { Card } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { setCurrentSession } from "@/lib/school/actions";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { settingsUser } from "@/lib/school/access";
import { can } from "@/lib/school/permissions";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const t = getT();
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const me = await settingsUser(`/admin/settings/sessions/${id}`);
  if (!can(me.permissions, "sessions.view")) return <NoAccess />;
  // The API has no single-session read: find it in the list (other schools' ids are simply not there).
  const r = await scall((c) => c.GET("/api/v1/academic-sessions", { cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <LoadProblem result={r} />;
  const s = r.data.find((x) => x.id === id);
  if (!s) notFound();
  const manage = can(me.permissions, "sessions.manage");
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <PageHeader title={s.name} back={{ href: "/admin/settings/sessions", label: t("sch.sessions.title") }} />
      {s.is_current ? (
        <div>
          <Pill tone="good">{t("sch.badge.current")}</Pill>
        </div>
      ) : null}
      {manage ? (
        <>
          <SessionForm session={s} />
          {s.is_current ? null : (
            <Card>
              <ActionButton action={setCurrentSession} fields={{ session_id: s.id }} label={t("sch.sessions.setCurrent")} />
            </Card>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t("sch.sessions.range", { from: s.starts_on, to: s.ends_on })}</p>
      )}
    </div>
  );
}
