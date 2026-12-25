"use client";

import { unstable_rethrow } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { FormAlert } from "@/components/auth/form-bits";
import { Pill } from "@/components/school/bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { USERNAME_RE } from "@/lib/parent/rules";
import { createParentLogin, linkSibling, reloadParentLogin, resetParentPassword, setParentLoginEnabled, type GuardianLogin, type LoginResult } from "@/lib/students/parent-actions";

type School = { name: string; logo: string | null };
type Ask = { kind: "reset" } | { kind: "disable" } | { kind: "close" } | { kind: "link"; id: string; name: string } | null;

const childName = (c: { first_name: string; last_name?: string | null }) => [c.first_name, c.last_name].filter(Boolean).join(" ");
const SLIP_EVENT = "fss:slip";

/** One guardian's parent-app login, on the student's page. */
export function ParentLogin({ initial, guardian, school }: { initial: GuardianLogin; guardian: string; school: School }) {
  const t = getT();
  const gid = initial.guardian_id;
  const [login, setLogin] = useState(initial);
  const [username, setUsername] = useState(initial.suggested_username ?? "");
  const [password, setPassword] = useState<string | null>(null); // only in memory, only until "Done"
  const [error, setError] = useState("");
  const [ask, setAsk] = useState<Ask>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const [slip, setSlip] = useState(false);
  const running = useRef(false); // a second tap before the button is redrawn must not send twice
  const panel = useRef<HTMLDivElement>(null);
  const open = password !== null;

  // The password is shown once: ask before anything takes this page away.
  useEffect(() => {
    if (!open) return;
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    const click = (e: MouseEvent) => {
      const link = (e.target as Element).closest?.("a[href]");
      if (!link || link.getAttribute("href")!.startsWith("tel:")) return;
      if (!window.confirm(getT()("pl.leave"))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    panel.current?.scrollIntoView({ block: "nearest" });
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", click, true);
    };
  }, [open]);
  // Only one slip is printed: the one whose button was pressed last.
  useEffect(() => {
    const other = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== gid) setSlip(false);
    };
    window.addEventListener(SLIP_EVENT, other);
    return () => window.removeEventListener(SLIP_EVENT, other);
  }, [gid]);

  const run = async (call: () => Promise<LoginResult>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setAsk(null);
    let result: LoginResult;
    try {
      result = await call();
    } catch (e) {
      unstable_rethrow(e); // redirect to login
      result = { kind: "error", error: t("pl.err.noAnswer") };
    }
    if (result.kind === "issued") {
      setLogin(result.login);
      setPassword(result.password);
      setCopied(null);
    } else if (result.kind === "ok") setLogin(result.login);
    else if (result.kind === "taken") {
      setUsername(result.suggested);
      setError(t("pl.err.taken", { name: result.suggested }));
    } else {
      setError(result.error);
      if (result.login) setLogin(result.login);
    }
    setBusy(false);
    running.current = false;
  };

  const create = () => {
    const name = username.trim();
    if (!USERNAME_RE.test(name)) return setError(t("pl.err.username"));
    void run(() => createParentLogin(gid, name));
  };

  const address = typeof window === "undefined" ? "" : window.location.host;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${school.name}\n${t("pl.slip.address")}: ${address}\n${t("auth.username")}: ${login.username}\n${t("auth.password")}: ${password}\n${t("pl.slip.change")}`);
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  };
  const print = () => {
    window.dispatchEvent(new CustomEvent(SLIP_EVENT, { detail: gid }));
    flushSync(() => setSlip(true));
    window.print();
  };

  const headOffice = login.needs_head_office; // a child in a branch this user does not manage
  const canCreate = login.state === "none" && login.can_reset;
  const mayPassword = login.can_reset || headOffice; // shown, but disabled when it needs the head office
  const manager = mayPassword || login.username != null;
  const siblings = login.unlinked_siblings ?? [];
  const children = login.children ?? [];

  return (
    <div className="flex w-full flex-col gap-2 border-t pt-3 text-sm" role="group" aria-label={t("pl.titleFor", { name: guardian })}>
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t("pl.title")}</span>
        <Pill tone={login.state === "active" ? "good" : login.state === "disabled" ? "warn" : "muted"}>{t(`pl.state.${login.state}`)}</Pill>
      </p>
      {login.username ? (
        <p className="break-all text-muted-foreground">
          {t("pl.username", { name: login.username })}
          {" · "}
          {login.last_login_at ? t("pl.lastLogin", { when: formatDateTime(login.last_login_at) }) : t("pl.never")}
          {login.must_change_password ? ` · ${t("pl.mustChange")}` : ""}
        </p>
      ) : null}
      {login.state !== "none" && children.length > 0 ? <p className="break-words text-muted-foreground">{t("pl.sees", { names: children.map(childName).join(", ") })}</p> : null}

      <FormAlert message={error} />

      {open ? (
        <div ref={panel} className="flex flex-col gap-3 rounded-lg border-2 border-primary p-3" data-testid="issued">
          <p className="font-semibold">{t("pl.once")}</p>
          <dl className="flex flex-col gap-2">
            <div>
              <dt className="text-xs text-muted-foreground">{t("auth.username")}</dt>
              <dd className="break-all font-mono text-lg">{login.username}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("pl.tempPassword")}</dt>
              <dd className="break-all font-mono text-lg" data-testid="temp-password">
                {password}
              </dd>
            </div>
          </dl>
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="outline" onClick={() => void copy()}>
              {t("pl.copy")}
            </Button>
            <Button type="button" variant="outline" onClick={print}>
              {t("pl.print")}
            </Button>
          </div>
          {copied ? (
            <p role="status" className="text-muted-foreground">
              {t(copied === "yes" ? "pl.copied" : "pl.copyFailed")}
            </p>
          ) : null}
          {ask?.kind === "close" ? (
            <Confirm
              text={t("pl.close.ask")}
              yes={t("pl.close.yes")}
              onYes={() => {
                setPassword(null);
                setSlip(false);
                setAsk(null);
              }}
              onNo={() => setAsk(null)}
            />
          ) : (
            <Button type="button" onClick={() => setAsk({ kind: "close" })}>
              {t("pl.done")}
            </Button>
          )}
        </div>
      ) : canCreate ? (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 font-medium">
            {t("pl.newUsername")}
            <input value={username} onChange={(e) => setUsername(e.target.value)} className={fieldClass} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </label>
          <Button type="button" disabled={busy} aria-busy={busy} onClick={create}>
            {busy ? t("sch.creating") : t("pl.create")}
          </Button>
        </div>
      ) : login.state === "none" ? (
        headOffice ? (
          <Button type="button" disabled>
            {t("pl.create")}
          </Button>
        ) : null
      ) : login.username && login.manageable ? (
        ask?.kind === "reset" ? (
          <Confirm text={t("pl.reset.ask")} yes={t("pl.reset.yes")} onYes={() => void run(() => resetParentPassword(gid))} onNo={() => setAsk(null)} />
        ) : ask?.kind === "disable" ? (
          <Confirm text={t("pl.disable.ask")} yes={t("pl.disable.yes")} onYes={() => void run(() => setParentLoginEnabled(gid, false))} onNo={() => setAsk(null)} />
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row">
            {mayPassword ? (
              <Button type="button" variant="outline" disabled={busy || headOffice} onClick={() => setAsk({ kind: "reset" })}>
                {t("pl.reset")}
              </Button>
            ) : null}
            {login.state === "disabled" ? (
              mayPassword ? (
                <Button type="button" variant="outline" disabled={busy || headOffice} onClick={() => void run(() => setParentLoginEnabled(gid, true))}>
                  {t("pl.enable")}
                </Button>
              ) : null
            ) : (
              <Button type="button" variant="outline" disabled={busy} onClick={() => setAsk({ kind: "disable" })}>
                {t("pl.disable")}
              </Button>
            )}
          </div>
        )
      ) : login.username ? (
        <p className="text-muted-foreground">{t("pl.otherRoles")}</p>
      ) : null}
      {headOffice && !open ? <p className="break-words text-muted-foreground">{t("pl.headOffice")}</p> : null}
      {error && !open ? (
        <Button type="button" variant="ghost" disabled={busy} onClick={() => void run(() => reloadParentLogin(gid))}>
          {t("pl.checkAgain")}
        </Button>
      ) : null}

      {manager && !open && siblings.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-md bg-muted p-2">
          <p className="break-words">{t("pl.notLinked", { names: siblings.map(childName).join(", ") })}</p>
          {ask?.kind === "link" ? (
            <Confirm text={t("pl.link.ask", { guardian, child: ask.name })} yes={t("pl.link.yes")} onYes={() => void run(() => linkSibling(gid, ask.id))} onNo={() => setAsk(null)} />
          ) : (
            siblings.map((s) => (
              <Button key={s.id} type="button" variant="outline" disabled={busy || headOffice} className="whitespace-normal break-words" onClick={() => setAsk({ kind: "link", id: s.id, name: childName(s) })}>
                {t("pl.link", { child: childName(s) })}
              </Button>
            ))
          )}
        </div>
      ) : null}

      {slip && open
        ? createPortal(
            <div className="print-slip">
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                {school.logo ? (
                  // eslint-disable-next-line @next/next/no-img-element -- small school logo from branding
                  <img src={school.logo} alt="" width={48} height={48} />
                ) : null}
                <strong style={{ fontSize: "18pt" }}>{school.name}</strong>
              </div>
              <p>{t("pl.slip.title", { name: guardian })}</p>
              <p>
                {t("pl.slip.address")}: <strong>{address}</strong>
              </p>
              <p>
                {t("auth.username")}: <strong style={{ fontFamily: "monospace" }}>{login.username}</strong>
              </p>
              <p>
                {t("auth.password")}: <strong style={{ fontFamily: "monospace" }}>{password}</strong>
              </p>
              <p>{t("pl.slip.change")}</p>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function Confirm({ text, yes, onYes, onNo }: { text: string; yes: string; onYes: () => void; onNo: () => void }) {
  const t = getT();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div ref={box} className="flex flex-col gap-2 rounded-md bg-warning p-2 text-warning-foreground">
      <p className="break-words">{text}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" className="whitespace-normal" onClick={onYes}>
          {yes}
        </Button>
        <Button type="button" variant="outline" className="text-foreground" onClick={onNo}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}
