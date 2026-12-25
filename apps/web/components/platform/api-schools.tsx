import Link from "next/link";
import { FeeCheckBadge } from "@/components/platform/fee-check-badge";
import { Pager } from "@/components/platform/pager";
import { StatusBadge } from "@/components/platform/status-badge";
import { StudentsCount } from "@/components/platform/students-count";
import { PlatformUnavailable } from "@/components/platform/unavailable";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { formatCount, formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { load } from "@/lib/platform/api";
import type { TenantStatus } from "@/mocks/tenants";

const PAGE = 20;
const STATUS = ["active", "trial", "suspended"] as const;

/** API-mode schools list: search + status filter + paging, all in the URL (works without JavaScript). */
export async function ApiSchools({ q, status, offset }: { q: string; status: string; offset: number }) {
  const t = getT();
  const st = (STATUS as readonly string[]).includes(status) ? (status as TenantStatus) : undefined;
  const data = await load((c) =>
    c.GET("/platform/v1/schools", { params: { query: { q: q || undefined, status: st, limit: PAGE, offset } }, cache: "no-store" }),
  );
  const filtered = Boolean(q || st);
  const href = (o: number) => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (st) p.set("status", st);
    if (o > 0) p.set("offset", String(o));
    const s = p.toString();
    return `/platform/schools${s ? `?${s}` : ""}`;
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{t("schools.title")}</h1>
        <Link href="/platform/schools/new" className={buttonVariants({ className: "w-full md:w-auto" })}>
          {t("platform.newSchool")}
        </Link>
      </div>

      <form key={`${q}|${st ?? ""}`} method="get" className="flex flex-col gap-3 md:flex-row md:items-end">
        <label className="flex flex-col gap-1 text-sm font-medium md:w-72">
          {t("schools.search")}
          <input type="search" name="q" defaultValue={q} placeholder={t("schools.searchPlaceholder")} className={fieldClass} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium md:w-48">
          {t("schools.col.status")}
          <select name="status" defaultValue={st ?? ""} className={fieldClass}>
            <option value="">{t("common.all")}</option>
            {STATUS.map((s) => (
              <option key={s} value={s}>
                {t(`status.${s}`)}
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
          <p className="text-sm">{filtered ? t("platform.schools.noMatch") : t("platform.schools.none")}</p>
          {filtered ? (
            <Link href="/platform/schools" className={buttonVariants({ variant: "outline" })}>
              {t("common.clearFilters")}
            </Link>
          ) : null}
        </Card>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {t("platform.schools.total", { count: String(data.total) })}
          </p>
          <ul className="flex flex-col gap-3 lg:hidden">
            {data.items.map((s) => (
              <li key={s.id}>
                <Link href={`/platform/schools/${s.id}`} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Card className="flex flex-col gap-2 hover:bg-muted">
                    <div className="flex items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="break-words font-semibold">{s.name}</p>
                        <p className="truncate text-xs text-muted-foreground">{s.primary_host ?? s.slug}</p>
                      </div>
                      <StatusBadge status={s.status as TenantStatus} />
                    </div>
                    <p className="text-sm">
                      {t("schools.branches", { count: formatCount(s.branches_count) })} · {t("platform.users", { count: formatCount(s.users_count) })}
                    </p>
                    <p className="flex flex-wrap items-center gap-2 text-sm">
                      {t("platform.col.students")} <StudentsCount school={s} />
                    </p>
                    <p className="flex flex-wrap items-center gap-2 text-sm">
                      {t("platform.col.feeCheck")} <FeeCheckBadge check={s.fee_check} />
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {s.last_login_at ? t("platform.lastLogin", { time: formatDateTime(s.last_login_at) }) : t("platform.neverLoggedIn")}
                    </p>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>

          <div className="hidden overflow-x-auto rounded-xl border lg:block">
            <table className="w-full text-sm">
              <thead className="bg-muted">
                <tr>
                  {(["school", "status", "host", "branches", "students", "users", "lastLogin", "feeCheck"] as const).map((col) => (
                    <th key={col} scope="col" className="px-3 py-2 text-start font-medium">
                      {t(`platform.col.${col}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.map((s) => (
                  <tr key={s.id} className="border-t hover:bg-muted">
                    <td className="px-3 py-2">
                      <Link href={`/platform/schools/${s.id}`} className="flex min-h-11 flex-col justify-center font-medium hover:underline">
                        {s.name}
                        <span className="text-xs font-normal text-muted-foreground">{s.slug}</span>
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge status={s.status as TenantStatus} />
                    </td>
                    <td className="px-3 py-2">{s.primary_host ?? ""}</td>
                    <td className="px-3 py-2 tabular-nums">{formatCount(s.branches_count)}</td>
                    <td className="px-3 py-2">
                      <StudentsCount school={s} />
                    </td>
                    <td className="px-3 py-2 tabular-nums">{formatCount(s.users_count)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{s.last_login_at ? formatDateTime(s.last_login_at) : t("platform.neverLoggedIn")}</td>
                    <td className="px-3 py-2">
                      <FeeCheckBadge check={s.fee_check} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager offset={offset} limit={PAGE} total={data.total} href={href} />
        </>
      )}
    </div>
  );
}
