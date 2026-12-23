import Link from "next/link";
import { Pager } from "@/components/platform/pager";
import { PlatformUnavailable } from "@/components/platform/unavailable";
import { SectionPlaceholder } from "@/components/section-placeholder";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { UUID_RE, load } from "@/lib/platform/api";
import { isApiMode } from "@/lib/tenant";

const PAGE = 25;
const ACTIONS = ["school.create", "school.suspend", "school.reactivate", "school.plan", "school.module", "school.branding", "flag.create", "flag.stage", "flag.pilot_add", "flag.pilot_remove", "plan.create", "plan.update", "plan.delete", "admin.login", "admin.logout", "admin.login_failed", "admin.locked"];

// Who changed what on the platform: append-only log, filter by school and action, paged.
export default async function AuditPage({ searchParams }: { searchParams: Promise<{ school?: string; action?: string; offset?: string }> }) {
  if (!isApiMode()) return <SectionPlaceholder section="audit" />;
  const t = getT();
  const sp = await searchParams;
  const school = sp.school && UUID_RE.test(sp.school) ? sp.school : "";
  const action = (sp.action ?? "").trim().slice(0, 60);
  const offset = Math.max(0, Math.floor(Number(sp.offset)) || 0);

  const [data, schools] = await Promise.all([
    load((c) => c.GET("/platform/v1/audit", { params: { query: { tenant_id: school || undefined, action: action || undefined, limit: PAGE, offset } }, cache: "no-store" })),
    load((c) => c.GET("/platform/v1/schools", { params: { query: { limit: 100 } }, cache: "no-store" })),
  ]);
  const href = (o: number) => {
    const p = new URLSearchParams();
    if (school) p.set("school", school);
    if (action) p.set("action", action);
    if (o > 0) p.set("offset", String(o));
    const s = p.toString();
    return `/platform/audit${s ? `?${s}` : ""}`;
  };
  const names = new Map((schools?.items ?? []).map((s) => [s.id, s.name]));

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold">{t("platform.audit.title")}</h1>
      <form key={`${school}|${action}`} method="get" className="flex flex-col gap-3 md:flex-row md:items-end">
        <label className="flex flex-col gap-1 text-sm font-medium md:w-72">
          {t("platform.audit.school")}
          <select name="school" defaultValue={school} className={fieldClass}>
            <option value="">{t("common.all")}</option>
            {(schools?.items ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium md:w-64">
          {t("platform.audit.action")}
          <select name="action" defaultValue={action} className={fieldClass}>
            <option value="">{t("common.all")}</option>
            {ACTIONS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit">{t("platform.apply")}</Button>
      </form>

      {!data ? (
        <PlatformUnavailable />
      ) : data.items.length === 0 ? (
        <Card className="flex flex-col items-start gap-3">
          <p className="text-sm">{t("platform.audit.none")}</p>
          {school || action ? (
            <Link href="/platform/audit" className={buttonVariants({ variant: "outline" })}>
              {t("common.clearFilters")}
            </Link>
          ) : null}
        </Card>
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {data.items.map((e) => (
              <li key={e.id}>
                <Card className="flex flex-col gap-1 text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-mono font-semibold break-all">{e.action}</p>
                    <p className="text-xs text-muted-foreground">{formatDateTime(e.at)}</p>
                  </div>
                  <p>
                    {t("platform.audit.by", { actor: e.actor_email })}
                    {e.target_tenant_id ? ` · ${names.get(e.target_tenant_id) ?? e.target ?? ""}` : e.target ? ` · ${e.target}` : ""}
                  </p>
                  {e.reason ? <p>{t("platform.audit.reason", { reason: e.reason })}</p> : null}
                  {e.ip ? <p className="text-xs text-muted-foreground">{t("platform.audit.ip", { ip: e.ip })}</p> : null}
                </Card>
              </li>
            ))}
          </ul>
          <Pager offset={offset} limit={PAGE} total={data.total} href={href} />
        </>
      )}
    </div>
  );
}
