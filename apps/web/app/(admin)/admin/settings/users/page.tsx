import Link from "next/link";
import { LoadProblem, NoAccess, PageHeader, Pill, RowLink } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { getT } from "@/lib/i18n";
import { scall, signal } from "@/lib/school/api";
import { settingsUser } from "@/lib/school/access";
import { can } from "@/lib/school/permissions";

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const t = getT();
  const me = await settingsUser("/admin/settings/users");
  if (!can(me.permissions, "users.view")) return <NoAccess />;
  const q = ((await searchParams).q ?? "").trim().slice(0, 100);
  const r = await scall((c) => c.GET("/api/v1/users", { cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <LoadProblem result={r} />;

  const needle = q.toLowerCase();
  const users = needle
    ? r.data.filter((u) => [u.username, u.email ?? "", u.phone ?? ""].some((v) => v.toLowerCase().includes(needle)))
    : r.data;
  const back = { href: "/admin/settings", label: t("sch.back") };
  return (
    <>
      <PageHeader title={t("sch.users.title")} description={t("sch.users.desc")} back={back} />
      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-end">
        <form role="search" className="flex flex-1 gap-2">
          <label htmlFor="user-q" className="sr-only">
            {t("sch.users.search")}
          </label>
          <input id="user-q" name="q" type="search" defaultValue={q} placeholder={t("sch.users.search")} className={fieldClass} />
          <button type="submit" className={buttonVariants({ variant: "outline" })}>
            {t("sch.users.searchBtn")}
          </button>
        </form>
        {can(me.permissions, "users.manage") ? (
          <Link href="/admin/settings/users/new" className={buttonVariants()}>
            {t("sch.users.add")}
          </Link>
        ) : null}
      </div>
      <p className="mb-2 text-sm text-muted-foreground" aria-live="polite">
        {t("sch.users.count", { shown: String(users.length), total: String(r.data.length) })}
      </p>
      {users.length === 0 ? (
        <p className="text-sm">{q ? t("sch.users.noMatch") : t("sch.users.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {users.map((u) => (
            <li key={u.id}>
              <RowLink href={`/admin/settings/users/${u.id}`}>
                <span className="flex items-center justify-between gap-2">
                  <span className="min-w-0 break-all font-semibold">{u.username}</span>
                  {u.status === "active" ? <Pill tone="good">{t("sch.badge.active")}</Pill> : <Pill tone="warn">{t("sch.badge.disabled")}</Pill>}
                </span>
                <span className="flex flex-wrap gap-1">
                  {u.roles.length === 0 ? (
                    <span className="text-sm text-muted-foreground">{t("sch.users.noRoles")}</span>
                  ) : (
                    u.roles.map((a) => <Pill key={a.id}>{a.role_key}</Pill>)
                  )}
                </span>
              </RowLink>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
