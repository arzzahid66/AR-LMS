"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { holdLeaveGuard } from "@/lib/leave-guard";

// Shared by the single parent login (student page) and the section's logins.

export type School = { name: string; logo: string | null };
export type Slip = { guardian: string; children?: string; username: string; password: string; validUntil: string };

/** The paper a parent gets. One layout for one slip or many. */
export function LoginSlip({ school, slip }: { school: School; slip: Slip }) {
  const t = getT();
  return (
    <div className="slip">
      <div className="slip-school">
        {school.logo ? (
          // eslint-disable-next-line @next/next/no-img-element -- small school logo from branding
          <img src={school.logo} alt="" width={32} height={32} />
        ) : null}
        <strong>{school.name}</strong>
      </div>
      <p>{t("pl.slip.title", { name: slip.guardian })}</p>
      {slip.children ? <p>{t("pl.slip.children", { names: slip.children })}</p> : null}
      <p>
        {t("pl.slip.address")}: <strong>{typeof window === "undefined" ? "" : window.location.host}</strong>
      </p>
      <p>
        {t("auth.username")}: <strong className="slip-code">{slip.username}</strong>
      </p>
      <p>
        {t("auth.password")}: <strong className="slip-code">{slip.password}</strong>
      </p>
      <p>{t("pl.slip.change")}</p>
      <p>{t("pl.validUntil", { when: formatDateTime(slip.validUntil) })}</p>
    </div>
  );
}

/** While passwords are only on this screen: ask before anything takes the page away. */
export function useLeaveWarning(active: boolean) {
  useEffect(() => (active ? holdLeaveGuard(() => window.confirm(getT()("pl.leave"))) : undefined), [active]);
}

export function Confirm({ text, yes, onYes, onNo }: { text: string; yes: string; onYes: () => void; onNo: () => void }) {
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
