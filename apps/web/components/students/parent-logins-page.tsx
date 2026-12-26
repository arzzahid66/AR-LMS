import { notFound } from "next/navigation";
import { LoadProblem, NoAccess, PageHeader } from "@/components/school/bits";
import { ParentLoginsBoard } from "@/components/students/parent-logins-board";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { studentsErrorKey } from "@/lib/students/errors";
import { getCurrentTenant } from "@/lib/tenant";

/** API mode: parent logins for one section of the current session. */
export async function ApiParentLoginsPage({ params }: { params: { section_id?: string } }) {
  const t = getT();
  const me = await settingsUser("/admin/students/parent-logins");
  const school = await getCurrentTenant();
  if (!school.feature_flags.includes("parent_portal")) notFound();
  if (!can(me.permissions, "students.manage")) return <NoAccess />;
  const sectionId = params.section_id && UUID_RE.test(params.section_id) ? params.section_id : null;
  const [classes, list] = await Promise.all([
    scall((c) => c.GET("/api/v1/students/classes", { cache: "no-store", signal: signal() })),
    sectionId ? scall((c) => c.GET("/api/v1/students/parent-logins", { params: { query: { section_id: sectionId } }, cache: "no-store", signal: signal() })) : null,
  ]);
  if (classes.kind !== "ok") return <LoadProblem result={classes} />;
  // A refusal with a known reason (no current session) says so; anything else is a load problem.
  const refused = list?.kind === "invalid" ? studentsErrorKey(list.detail) : null;
  const sections = classes.data.flatMap((c) => c.sections.map((s) => ({ id: s.id, name: `${c.name} - ${s.name}` })));

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={t("plb.title")} description={t("plb.desc")} back={{ href: "/admin/students", label: t("acd.students.back") }} />
      <Card>
        {/* A plain GET form: choosing another section is a full page load, so a slip warning is asked first. */}
        <form method="get" className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="flex flex-1 flex-col gap-1 text-sm font-medium">
            {t("plb.section")}
            <select name="section_id" required defaultValue={sectionId ?? ""} className={fieldClass}>
              <option value="">{t("plb.pick")}</option>
              {sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" variant="outline">
            {t("plb.show")}
          </Button>
        </form>
      </Card>
      {list && sectionId ? (
        list.kind === "ok" ? (
          <ParentLoginsBoard key={sectionId} sectionId={sectionId} initial={list.data} school={{ name: school.tenant.name, logo: school.branding.logo_url }} />
        ) : refused ? (
          <Card role="alert">{t(refused)}</Card>
        ) : (
          <LoadProblem result={list} />
        )
      ) : null}
    </div>
  );
}
