import Link from "next/link";
import { LoadProblem, NoAccess, PageHeader, RowLink } from "@/components/school/bits";
import { Avatar, Joined, StatusPill, fullName } from "@/components/students/bits";
import { PlanNotice } from "@/components/students/plan-notice";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { loadPlanUsage } from "@/lib/students/plan-usage";
import { getCurrentTenant } from "@/lib/tenant";

type Params = { q?: string; class_id?: string; section_id?: string; status?: string; page?: string };
const STATUSES = ["active", "inactive", "alumni"] as const;
const PAGE_SIZE = 20;

/** API mode: the real students list (search, class / section / status filters, paging). */
export async function ApiStudentsPage({ params }: { params: Params }) {
  const t = getT();
  const me = await settingsUser("/admin/students");
  if (!can(me.permissions, "students.view")) return <NoAccess />;
  const q = (params.q ?? "").trim().slice(0, 100);
  const status = STATUSES.find((s) => s === params.status) ?? "";
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const manage = can(me.permissions, "students.manage");
  const parentLogins = manage && (await getCurrentTenant()).feature_flags.includes("parent_portal");
  const [list, classes, usage] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/students", {
        params: { query: { q: q || undefined, class_id: params.class_id || undefined, section_id: params.section_id || undefined, status: status || undefined, page, page_size: PAGE_SIZE } },
        cache: "no-store",
        signal: signal(),
      }),
    ),
    can(me.permissions, "academics.view") ? scall((c) => c.GET("/api/v1/students/classes", { cache: "no-store", signal: signal() })) : null,
    manage ? loadPlanUsage() : null,
  ]);
  if (list.kind !== "ok") return <LoadProblem result={list} />;
  const { items, total } = list.data;
  const classList = classes?.kind === "ok" ? classes.data : [];
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = Boolean(q || params.class_id || params.section_id || status);
  const link = (p: number) => {
    const sp = new URLSearchParams();
    if (q) sp.set("q", q);
    if (params.class_id) sp.set("class_id", params.class_id);
    if (params.section_id) sp.set("section_id", params.section_id);
    if (status) sp.set("status", status);
    sp.set("page", String(p));
    return `/admin/students?${sp.toString()}`;
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title={t("acd.students.title")} description={t("acd.students.desc")} />
        {manage ? (
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/students/new" className={buttonVariants()}>
              {t("acd.students.add")}
            </Link>
            <Link href="/admin/students/import" className={buttonVariants({ variant: "outline" })}>
              {t("imp.open")}
            </Link>
            {parentLogins ? (
              <Link href="/admin/students/parent-logins" className={buttonVariants({ variant: "outline" })}>
                {t("plb.title")}
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>

      <PlanNotice usage={usage} />

      <form role="search" className="grid grid-cols-2 items-end gap-3 md:grid-cols-[2fr_1fr_1fr_1fr_auto]">
        <label className="col-span-2 flex flex-col gap-1 text-sm font-medium md:col-span-1">
          {t("acd.students.search")}
          <input type="search" name="q" defaultValue={q} className={fieldClass} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("acd.students.class")}
          <select name="class_id" defaultValue={params.class_id ?? ""} className={fieldClass}>
            <option value="">{t("acd.students.allClasses")}</option>
            {classList.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("acd.students.section")}
          <select name="section_id" defaultValue={params.section_id ?? ""} className={fieldClass}>
            <option value="">{t("acd.students.allSections")}</option>
            {classList.flatMap((c) => c.sections.map((s) => (
              <option key={s.id} value={s.id}>
                {c.name} - {s.name}
              </option>
            )))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("acd.students.status")}
          <select name="status" defaultValue={status} className={fieldClass}>
            <option value="">{t("common.all")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`acd.status.${s}`)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          {t("acd.students.searchBtn")}
        </button>
      </form>

      <p className="text-sm text-muted-foreground" aria-live="polite">
        {t("acd.students.count", { shown: String(items.length), total: String(total) })}
      </p>

      {items.length === 0 ? (
        <Card className="flex flex-col items-start gap-3">
          <p className="text-sm">{filtered ? t("acd.students.noMatch") : t("acd.students.empty")}</p>
          {filtered ? (
            <Link href="/admin/students" className={buttonVariants({ variant: "outline" })}>
              {t("acd.students.clear")}
            </Link>
          ) : null}
        </Card>
      ) : (
        <>
          <ul className="flex flex-col gap-2 md:hidden">
            {items.map((s) => (
              <li key={s.id}>
                <RowLink href={`/admin/students/${s.id}`}>
                  <span className="flex items-center gap-3">
                    <Avatar name={fullName(s)} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{fullName(s)}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {s.admission_no} · {s.class_name ? `${s.class_name}-${s.section_name}` : t("acd.students.notEnrolled")}
                      </span>
                      {s.guardian_name ? <span className="block truncate text-xs text-muted-foreground"><Joined parts={[s.guardian_name, s.guardian_phone]} /></span> : null}
                    </span>
                    <StatusPill status={s.status} />
                  </span>
                </RowLink>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto rounded-xl border bg-card md:block">
            <table className="w-full text-sm">
              <thead className="bg-muted">
                <tr>
                  {(["name", "admissionNo", "class", "guardian", "status"] as const).map((col) => (
                    <th key={col} scope="col" className="px-3 py-2 text-start font-medium">
                      {t(`acd.students.col.${col}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id} className="border-t hover:bg-muted/60">
                    <td className="px-3 py-1">
                      <Link href={`/admin/students/${s.id}`} className="flex min-h-11 items-center gap-3 font-medium hover:underline">
                        <Avatar name={fullName(s)} />
                        {fullName(s)}
                      </Link>
                    </td>
                    <td className="px-3 py-1 tabular-nums">{s.admission_no}</td>
                    <td className="px-3 py-1">{s.class_name ? `${s.class_name}-${s.section_name}` : t("acd.students.notEnrolled")}</td>
                    <td className="px-3 py-1">
                      <Joined parts={[s.guardian_name, s.guardian_phone]} />
                    </td>
                    <td className="px-3 py-1">
                      <StatusPill status={s.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {pages > 1 ? (
        <nav aria-label={t("acd.students.title")} className="flex items-center justify-between gap-2">
          {page > 1 ? (
            <Link href={link(page - 1)} className={buttonVariants({ variant: "outline" })}>
              {t("acd.students.prev")}
            </Link>
          ) : (
            <span />
          )}
          <span className="text-sm text-muted-foreground">{t("acd.students.page", { page: String(page), pages: String(pages) })}</span>
          {page < pages ? (
            <Link href={link(page + 1)} className={buttonVariants({ variant: "outline" })}>
              {t("acd.students.next")}
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </div>
  );
}
