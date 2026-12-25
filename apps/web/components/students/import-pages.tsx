import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/school/action-button";
import { LoadProblem, NoAccess, PageHeader, Pill } from "@/components/school/bits";
import { ImportSummary } from "@/components/students/import-bits";
import { ImportCheck } from "@/components/students/import-check";
import { ImportUpload } from "@/components/students/import-upload";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { formatCount, formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { branchChoices, can } from "@/lib/school/permissions";
import { CALL_MS, compactReport, openSessions } from "@/lib/students/import";
import { discardImport } from "@/lib/students/import-actions";
import { queued } from "@/lib/students/import-route";

const get = () => ({ cache: "no-store" as const, signal: signal() });

function DownloadFailed({ why }: { why?: string }) {
  if (!why) return null;
  return (
    <p role="alert" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
      {getT()(why === "busy" || why === "tooMany" ? `imp.busy.${why}` : "imp.downloadFailed")}
    </p>
  );
}

/** Students -> Import: instructions, template, upload, and the uploads made before. */
export async function ApiImportHomePage({ download }: { download?: string }) {
  const t = getT();
  const me = await settingsUser("/admin/students/import");
  // /auth/me has no students.* permissions while the module is off.
  if (!can(me.permissions, "students.manage")) return <NoAccess />;
  const [imports, branches, sessions] = await Promise.all([
    scall((c) => c.GET("/api/v1/students/imports", get())),
    scall((c) => c.GET("/api/v1/branches", get())),
    scall((c) => c.GET("/api/v1/academic-sessions", get())),
  ]);
  if (imports.kind !== "ok") return <LoadProblem result={imports} />;
  if (branches.kind === "unavailable") return <LoadProblem result={branches} />;
  if (sessions.kind === "unavailable") return <LoadProblem result={sessions} />;
  const branchList = branches.kind === "ok" ? branchChoices(me.allowed_branch_ids, branches.data.filter((b) => b.is_active)) : [];
  const sessionList = sessions.kind === "ok" ? sessions.data : [];
  const open = openSessions(sessionList);
  const branchName = new Map(branches.kind === "ok" ? branches.data.map((b) => [b.id, b.name]) : []);
  const sessionName = new Map(sessionList.map((s) => [s.id, s.name]));
  const listed = imports.data.filter((i) => i.status === "checked" || i.status === "imported");

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <PageHeader title={t("imp.title")} description={t("imp.desc")} back={{ href: "/admin/students", label: t("acd.students.back") }} />
      <DownloadFailed why={download} />

      <Card className="flex flex-col gap-3">
        <CardTitle>{t("imp.step1")}</CardTitle>
        <ul className="list-disc ps-5 text-sm">
          <li>{t("imp.help.template")}</li>
          <li>{t("imp.help.dates")}</li>
          <li>{t("imp.help.dashes")}</li>
          <li>{t("imp.help.save")}</li>
        </ul>
        {/* A file, not a page. No `download` attribute: a failure must come back to this page, not be saved. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/admin/students/import/template" className={buttonVariants({ variant: "outline" })}>
          {t("imp.template")}
        </a>
      </Card>

      <Card className="flex flex-col gap-3">
        <CardTitle>{t("imp.step2")}</CardTitle>
        {branchList.length > 0 && open.length > 0 ? (
          <ImportUpload
            branches={branchList.map((b) => ({ id: b.id, name: b.name }))}
            sessions={open.map((s) => ({ id: s.id, name: s.name }))}
            currentSession={(open.find((s) => s.is_current) ?? open[0]).id}
          />
        ) : (
          <p role="alert" className="text-sm">
            {t("imp.cannotChoose")}
          </p>
        )}
      </Card>

      {listed.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">{t("imp.earlier")}</h2>
          <ul className="flex flex-col gap-2">
            {listed.map((i) => (
              <li key={i.id} className="flex flex-col gap-2 rounded-xl border bg-card p-3 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 font-semibold">
                    {[branchName.get(i.branch_id), sessionName.get(i.session_id)].filter(Boolean).join(" · ")}
                  </p>
                  <Pill tone={i.status === "imported" ? "good" : "warn"}>{t(i.status === "imported" ? "imp.state.imported" : "imp.state.open")}</Pill>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("imp.fileRows", { count: formatCount(i.row_count), when: formatDateTime(i.created_at) })}
                </p>
                {i.summary ? <p>{t("imp.done.title", { count: formatCount(i.summary.imported) })}</p> : null}
                {i.status === "checked" ? (
                  <>
                    <Link href={`/admin/students/import/${i.id}`} className={buttonVariants()}>
                      {t("imp.continue")}
                    </Link>
                    <ActionButton action={discardImport} fields={{ import_id: i.id }} label={t("imp.discard")} confirm lostMessage="sch.err.unavailable" />
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** One upload: its check (while open) or what it imported. */
export async function ApiImportCheckPage({ id, download }: { id: string; download?: string }) {
  const t = getT();
  const me = await settingsUser("/admin/students/import");
  if (!can(me.permissions, "students.manage")) return <NoAccess />;
  if (!UUID_RE.test(id)) notFound();
  const report = await queued((c) =>
    c.GET("/api/v1/students/imports/{import_id}", { params: { path: { import_id: id } }, cache: "no-store", signal: AbortSignal.timeout(CALL_MS) }),
  );
  if (report.kind === "busy") {
    return (
      <div className="flex max-w-3xl flex-col gap-4">
        <PageHeader title={t("imp.title")} back={{ href: "/admin/students/import", label: t("imp.back") }} />
        <Card role="alert" className="flex flex-col gap-3">
          <p className="text-sm">{t(`imp.busy.${report.why}`)}</p>
          {/* A plain link: the page is loaded again from the server. */}
          <a href={`/admin/students/import/${id}`} className={buttonVariants()}>
            {t("app.retry")}
          </a>
        </Card>
      </div>
    );
  }
  if (report.kind !== "ok") return <LoadProblem result={report} />;
  const data = compactReport(report.data);

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <PageHeader title={t("imp.title")} back={{ href: "/admin/students/import", label: t("imp.back") }} />
      <DownloadFailed why={download} />
      {data.status === "imported" && data.summary ? <ImportSummary summary={data.summary} /> : <ImportCheck key={data.id} initial={data} />}
    </div>
  );
}
