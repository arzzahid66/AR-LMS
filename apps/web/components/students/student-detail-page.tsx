import Link from "next/link";
import { LoadProblem, NoAccess, PageHeader, Pill } from "@/components/school/bits";
import { ActionButton } from "@/components/school/action-button";
import { Avatar, Fact, StatusPill, fullName } from "@/components/students/bits";
import { EditStudentForm, EnrollForm } from "@/components/students/forms";
import { ParentLogin } from "@/components/students/parent-login";
import { UnlinkGuardian } from "@/components/students/unlink-guardian";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { setStudentStatus } from "@/lib/students/actions";
import { getCurrentTenant } from "@/lib/tenant";

export async function ApiStudentDetailPage({ id }: { id: string }) {
  const t = getT();
  const me = await settingsUser(`/admin/students/${id}`);
  if (!can(me.permissions, "students.view")) return <NoAccess />;
  if (!UUID_RE.test(id)) return <LoadProblem result={{ kind: "not_found" }} />;
  const manage = can(me.permissions, "students.manage");
  const [r, classes] = await Promise.all([
    scall((c) => c.GET("/api/v1/students/{student_id}", { params: { path: { student_id: id } }, cache: "no-store", signal: signal() })),
    manage && can(me.permissions, "academics.view") ? scall((c) => c.GET("/api/v1/students/classes", { cache: "no-store", signal: signal() })) : null,
  ]);
  if (r.kind !== "ok") return <LoadProblem result={r} />;
  const s = r.data;
  const name = fullName(s);
  const sections = classes?.kind === "ok" ? classes.data.filter((c) => c.branch_id === s.branch_id).flatMap((c) => c.sections.map((x) => ({ id: x.id, name: `${c.name} - ${x.name}` }))) : [];
  const nextStatus = (["active", "inactive", "alumni"] as const).filter((x) => x !== s.status);
  // Parent logins: the API answers 403 while the school has the parent app off, and nothing is shown.
  const [school, logins] = await Promise.all([
    getCurrentTenant(),
    Promise.all(s.guardians.map((g) => scall((c) => c.GET("/api/v1/students/guardians/{guardian_id}/login", { params: { path: { guardian_id: g.id } }, cache: "no-store", signal: signal() })))),
  ]);

  return (
    <div className="flex max-w-2xl flex-col gap-4 [overflow-wrap:anywhere]">
      <PageHeader title={name} back={{ href: "/admin/students", label: t("acd.students.back") }} />
      <Card className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <Avatar name={name} size="lg" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-lg font-semibold">{name}</p>
            <p className="text-sm text-muted-foreground">{s.admission_no}</p>
          </div>
          <StatusPill status={s.status} />
        </div>
        <dl className="grid grid-cols-2 gap-3">
          <Fact label={t("acd.detail.admissionNo")} value={s.admission_no} />
          <Fact label={t("acd.new.gender")} value={s.gender ? t(`acd.new.${s.gender}`) : null} />
          <Fact label={t("acd.new.dob")} value={s.dob} />
          <Fact label={t("acd.new.family")} value={s.family.family_no} />
        </dl>
      </Card>

      <Card className="flex flex-col gap-3">
        <CardTitle>{t("acd.detail.enrollment")}</CardTitle>
        {s.enrollment ? (
          <p className="text-base font-medium">
            {s.enrollment.class_name} - {s.enrollment.section_name}
            {s.enrollment.roll_no ? <span className="ms-2 text-sm font-normal text-muted-foreground">{t("acd.students.roll", { no: String(s.enrollment.roll_no) })}</span> : null}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{t("acd.detail.notEnrolled")}</p>
        )}
        {manage && s.status === "active" && sections.length > 0 ? <EnrollForm studentId={s.id} sections={sections} current={s.enrollment} /> : null}
      </Card>

      <Card className="flex flex-col gap-3">
        <CardTitle>{t("acd.detail.guardians")}</CardTitle>
        {s.guardians.length === 0 ? <p className="text-sm text-muted-foreground">{t("acd.detail.noGuardians")}</p> : null}
        <ul className="flex flex-col gap-2">
          {s.guardians.map((g, i) => (
            <li key={g.id} className="flex flex-col gap-3 rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-3">
              <Avatar name={fullName(g)} />
              <div className="min-w-48 flex-1">
                <p className="break-words font-medium">{fullName(g)}</p>
                <p className="truncate text-xs text-muted-foreground">{[t(`acd.rel.${(["father", "mother", "guardian"] as string[]).includes(g.relation) ? (g.relation as "father") : "other"}`), g.phone].filter(Boolean).join(" · ")}</p>
              </div>
              {g.is_primary ? <Pill tone="good">{t("acd.detail.primary")}</Pill> : null}
              {g.phone && !g.phone.includes("*") ? (
                <a href={`tel:${g.phone.replace(/[^0-9+]/g, "")}`} className={buttonVariants({ variant: "outline" })}>
                  {t("acd.new.phone")}
                </a>
              ) : null}
              </div>
              {logins[i].kind === "ok" ? <ParentLogin initial={logins[i].data} guardian={fullName(g)} school={{ name: school.tenant.name, logo: school.branding.logo_url }} canManage={manage} /> : null}
              {manage && s.guardians.length > 1 ? (
                <UnlinkGuardian
                  studentId={s.id}
                  guardianId={g.id}
                  guardian={fullName(g)}
                  child={name}
                  primary={g.is_primary}
                  // Parent logins off (403): the family flag is the best we know.
                  hasLogin={logins[i].kind === "ok" ? logins[i].data.state !== "none" : s.family.has_parent_login}
                />
              ) : null}
            </li>
          ))}
        </ul>
      </Card>

      <Card className="flex flex-col gap-3">
        <CardTitle>{t("acd.detail.siblings")}</CardTitle>
        {s.siblings.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {s.siblings.map((x) => (
              <li key={x.id}>
                <Link href={`/admin/students/${x.id}`} className="flex min-h-11 items-center gap-2 text-sm font-medium underline">
                  {fullName(x)} <span className="shrink-0 font-normal text-muted-foreground">{x.admission_no}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
        {manage ? (
          <Link href={`/admin/students/new?family=${s.family.id}&fno=${encodeURIComponent(s.family.family_no)}`} className={buttonVariants({ variant: "outline" })}>
            {t("acd.detail.addSibling")}
          </Link>
        ) : null}
      </Card>

      {manage ? (
        <>
          <EditStudentForm student={s} />
          <Card className="flex flex-col gap-3">
            <CardTitle>{t("acd.detail.statusTitle")}</CardTitle>
            <div className="flex flex-col gap-2 md:flex-row">
              {nextStatus.map((st) => (
                <ActionButton key={st} action={setStudentStatus} fields={{ student_id: s.id, status: st }} label={t("acd.detail.setStatus", { status: t(`acd.status.${st}`).toLowerCase() })} confirm />
              ))}
            </div>
          </Card>
        </>
      ) : null}
    </div>
  );
}
