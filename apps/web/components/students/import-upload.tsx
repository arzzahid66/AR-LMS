"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { getT } from "@/lib/i18n";
import { fileProblem, uploadError } from "@/lib/students/import";

type Option = { id: string; name: string };

/** Choose branch, academic year and file, then send the file's bytes for checking. */
export function ImportUpload({ branches, sessions, currentSession }: { branches: Option[]; sessions: Option[]; currentSession: string }) {
  const t = getT();
  const router = useRouter();
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const busy = useRef(false); // a second tap before the button is redrawn must not send the file twice

  const pick = (next: File | undefined) => {
    const problem = next ? fileProblem(next) : null;
    setError(problem ? t(problem) : "");
  };

  // Read from the form itself: a file or branch picked before the page's scripts were ready counts too.
  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy.current) return;
    const form = new FormData(event.currentTarget);
    const file = form.get("file");
    if (!(file instanceof File) || !file.name) return setError(t("imp.up.pick"));
    const problem = fileProblem(file);
    if (problem) return setError(t(problem));
    busy.current = true;
    setWorking(true);
    setError("");
    const stop = (message: string) => {
      busy.current = false;
      setWorking(false);
      setError(message);
    };
    try {
      const res = await fetch(`/admin/students/import/upload?${new URLSearchParams({ branch_id: String(form.get("branch_id")), session_id: String(form.get("session_id")) })}`, {
        method: "POST",
        headers: { "Content-Type": "text/csv" },
        body: file,
        cache: "no-store",
        signal: AbortSignal.timeout(150_000),
      });
      const isJson = res.headers.get("content-type")?.startsWith("application/json");
      const body = isJson ? ((await res.json()) as { id?: string; detail?: string }) : null;
      // Stays busy while the check page loads.
      if (res.status === 201 && body?.id) return router.push(`/admin/students/import/${body.id}`);
      // A page instead of an answer means the sign-in ran out.
      const { key, vars } = uploadError(res.ok ? 401 : res.status, body?.detail);
      stop(t(key, vars));
    } catch {
      stop(t("imp.up.network"));
    }
  };

  return (
    <form onSubmit={send} noValidate className="flex flex-col gap-3">
      <div className="grid gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("acd.setup.branch")}
          <select name="branch_id" disabled={working} className={fieldClass}>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("imp.session")}
          <select name="session_id" defaultValue={currentSession} disabled={working} className={fieldClass}>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t("imp.file")}
        <input
          type="file"
          name="file"
          accept=".csv,text/csv,text/comma-separated-values"
          disabled={working}
          onChange={(e) => pick(e.target.files?.[0])}
          className={`${fieldClass} py-2 text-sm`}
        />
        <span className="text-xs font-normal text-muted-foreground">{t("imp.fileHint")}</span>
      </label>
      <FormAlert message={error} />
      <Button type="submit" disabled={working} aria-busy={working}>
        {working ? <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null}
        {working ? t("imp.checking") : t("imp.check")}
      </Button>
      {working ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("imp.wait")}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{t("imp.replaces")}</p>
      )}
    </form>
  );
}
