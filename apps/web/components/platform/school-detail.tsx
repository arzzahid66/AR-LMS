"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { StatusBadge } from "@/components/platform/status-badge";
import { PrototypeNote } from "@/components/platform/prototype-note";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { formatCount, formatDate, formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import type { PlatformSchool } from "@/mocks/platform";
import type { ModuleKey, TenantStatus } from "@/mocks/tenants";

/** One school in the console. Status and module switches are local state only (prototype). */
export function SchoolDetail({ school, plan }: { school: PlatformSchool; plan: string }) {
  const t = getT();
  const { tenant, branding, usage, subscription } = school;
  const [status, setStatus] = useState<TenantStatus>(tenant.status);
  const [enabled, setEnabled] = useState<Record<ModuleKey, boolean>>(
    () => Object.fromEntries(school.modules.map((m) => [m.module_key, m.enabled])) as Record<ModuleKey, boolean>,
  );
  const suspended = status === "suspended";

  return (
    <div className="flex flex-col gap-4">
      <Link href="/platform/schools" className="inline-flex min-h-11 items-center self-start text-sm font-medium hover:underline">
        <span aria-hidden="true" className="rtl:rotate-180">←</span>&nbsp;{t("school.back")}
      </Link>

      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold">{tenant.name}</h1>
            <StatusBadge status={status} />
          </div>
          <p className="text-sm text-muted-foreground">{t("school.subdomain", { slug: tenant.slug })}</p>
          <p className="text-sm text-muted-foreground">{t("school.since", { plan, date: formatDate(subscription.starts_on) })}</p>
        </div>
        {/* Reactivating makes the school active (planned: the API decides from the subscription). */}
        <Button variant="outline" className="w-full md:w-auto" onClick={() => setStatus(suspended ? "active" : "suspended")}>
          {suspended ? t("school.reactivate") : t("school.suspend")}
        </Button>
      </div>

      {suspended ? (
        <p role="status" className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">
          {t("school.suspendedNote")}
        </p>
      ) : null}
      <PrototypeNote />

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardTitle>{t("school.branding")}</CardTitle>
          {/* Colours come from the school's own branding data. */}
          <div
            className="mt-3 flex items-center gap-3 rounded-lg px-3 py-3"
            style={{ background: branding.primary_color, color: branding.primary_foreground_color }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- school logo from branding */}
            <img src={branding.logo_url} alt="" width={40} height={40} className="size-10 shrink-0 rounded-md" />
            <span className="min-w-0 truncate font-semibold">{tenant.name}</span>
          </div>
          <p className="mt-3 flex items-center gap-2 text-sm">
            <span aria-hidden="true" className="size-4 shrink-0 rounded border" style={{ background: branding.primary_color }} />
            {t("school.brandColour", { color: branding.primary_color })}
          </p>
          <p className="mt-1 text-sm">{branding.show_powered_by ? t("school.poweredByOn") : t("school.poweredByOff")}</p>
        </Card>

        <Card>
          <CardTitle>{t("school.usage")}</CardTitle>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
            <Stat label={t("schools.col.branches")} value={formatCount(usage.branches_count)} />
            {/* dir="ltr": in RTL (Urdu) the bidi algorithm would otherwise show "cap / count". */}
            <Stat
              label={t("schools.col.students")}
              value={<span dir="ltr">{`${formatCount(usage.students_count)} / ${formatCount(subscription.student_cap)}`}</span>}
            />
            <Stat label={t("schools.col.staff")} value={formatCount(usage.staff_count)} />
            <Stat label={t("schools.col.lastActivity")} value={formatDateTime(usage.last_activity_at)} />
          </dl>
        </Card>
      </div>

      <Card>
        <CardTitle>{t("school.modules")}</CardTitle>
        <CardDescription>{t("school.modulesHint")}</CardDescription>
        <ul className="mt-3 divide-y">
          {school.modules.map((m) => {
            const limits = Object.entries(m.limits);
            const on = enabled[m.module_key];
            return (
              <li key={m.module_key} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{t(`module.${m.module_key}`)}</p>
                  <p className="text-xs text-muted-foreground">
                    {limits.length === 0
                      ? t("school.noLimits")
                      : limits.map(([key, value]) => limitLabel(key, value)).join(" · ")}
                  </p>
                </div>
                <Switch
                  checked={on}
                  onCheckedChange={(next) => setEnabled((prev) => ({ ...prev, [m.module_key]: next }))}
                  label={t(`module.${m.module_key}`)}
                  stateLabel={on ? t("school.on") : t("school.off")}
                />
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}

function limitLabel(key: string, value: number): string {
  // Only known limits have a label; unknown keys fall back to "key: value".
  if (key === "students_cap") return getT()("limit.students_cap", { value: formatCount(value) });
  return `${key}: ${formatCount(value)}`;
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-semibold">{value}</dd>
    </div>
  );
}
