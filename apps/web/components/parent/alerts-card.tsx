"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { getT } from "@/lib/i18n";
import { removePhone, savePhone, setMutePresent } from "@/lib/parent/alert-actions";
import { endPhone, phoneState, syncPhone, turnOn, type PhoneState, type Worker } from "@/lib/parent/push";
import type { MessageKey } from "@/messages/en";

// Parent alerts on this phone (M3). The browser is asked for permission only after a tap on "Turn on".

const DISMISSED = "fss_alerts_hint"; // holds "<school>:<user>": the Home card was closed by this login

const STATE_TEXT: Record<PhoneState, MessageKey> = {
  on: "al.on",
  off: "al.off",
  blocked: "al.blocked",
  unsupported: "al.unsupported",
  ios: "al.ios",
};

/** On every app load: re-send this phone to the server, or drop another login's subscription. */
export function PhoneAlertsSync({ worker, publicKey }: { worker: Worker; publicKey: string }) {
  const { owner, name, body } = worker;
  useEffect(() => {
    void syncPhone({ owner, name, body }, publicKey, (phone) => savePhone(phone, owner)).catch(() => {}); // next load tries again
  }, [owner, name, body, publicKey]);
  return null;
}

export function AlertsCard({
  worker,
  publicKey,
  mutePresent,
  home = false,
}: {
  worker: Worker;
  publicKey: string | null; // null: the server cannot send yet
  mutePresent: boolean;
  /** Home: a hint that can be closed, only while there is something for the parent to do. */
  home?: boolean;
}) {
  const t = getT();
  const [state, setState] = useState<PhoneState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [muted, setMuted] = useState(mutePresent);
  const [hidden, setHidden] = useState(home);
  const [turnedOnHere, setTurnedOnHere] = useState(false);
  const { owner } = worker;

  useEffect(() => {
    let live = true;
    phoneState(owner)
      .catch((): PhoneState => "unsupported")
      .then((next) => {
        if (!live) return;
        setState(next);
        if (home) setHidden(readDismissed() === owner);
      });
    return () => {
      live = false;
    };
  }, [owner, home]);

  async function enable() {
    if (!publicKey) return;
    setBusy(true);
    setError(null);
    const result = await turnOn(worker, publicKey); // asks for permission: must be the first await
    if (result.kind === "ok") {
      const saved = await savePhone(result.phone, owner).catch(() => "failed" as const);
      if (saved === "ok") {
        setState("on");
        setTurnedOnHere(true);
      } else {
        await endPhone(); // never say "on" for a phone the school does not know
        setState("off");
        setError(saved === "unsupported" ? "al.err.service" : saved === "not_set_up" ? "al.notReady" : "al.err.on");
      }
    } else if (result.kind === "blocked") setState("blocked");
    else if (result.kind === "failed") setError("al.err.on");
    setBusy(false);
  }

  async function disable() {
    setBusy(true);
    setError(null);
    const endpoint = await endPhone();
    setState("off");
    // The phone has stopped already; the server also finds out at the next alert.
    if (endpoint) await removePhone(endpoint).catch(() => {});
    setBusy(false);
  }

  async function mute(next: boolean) {
    setMuted(next);
    setError(null);
    if (!(await setMutePresent(next, owner).catch(() => false))) {
      setMuted(!next);
      setError("al.err.mute");
    }
  }

  if (home && (hidden || !publicKey || !(state === "off" || state === "ios" || turnedOnHere))) return null;

  return (
    <Card className="flex flex-col gap-3" data-testid="alerts-card">
      <CardTitle>{t("al.title")}</CardTitle>
      <CardDescription className="mt-0">{t("al.intro")}</CardDescription>
      {!publicKey ? (
        <p className="text-sm font-medium">{t("al.notReady")}</p>
      ) : state === null ? (
        <p className="text-sm text-muted-foreground">{t("al.checking")}</p>
      ) : (
        <>
          <p className="text-sm font-medium" role="status">
            {t(STATE_TEXT[state])}
          </p>
          {state === "off" ? (
            <Button type="button" onClick={enable} disabled={busy}>
              {busy ? t("al.turningOn") : t("al.turnOn")}
            </Button>
          ) : null}
          {state === "on" && !home ? (
            <Button type="button" variant="outline" onClick={disable} disabled={busy}>
              {t("al.turnOff")}
            </Button>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
          {t(error)}
        </p>
      ) : null}
      {publicKey && !home ? (
        <div className="flex items-center justify-between gap-2 border-t pt-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t("al.mute")}</p>
            <p className="text-xs text-muted-foreground">{t("al.muteHint")}</p>
          </div>
          <Switch checked={muted} onCheckedChange={mute} label={t("al.mute")} stateLabel={muted ? t("al.yes") : t("al.no")} />
        </div>
      ) : null}
      {home && state !== "on" ? (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            writeDismissed(owner);
            setHidden(true);
          }}
        >
          {t("al.notNow")}
        </Button>
      ) : null}
    </Card>
  );
}

// Storage can be refused (private mode): then the hint simply shows again.
function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISSED);
  } catch {
    return null;
  }
}

function writeDismissed(owner: string): void {
  try {
    window.localStorage.setItem(DISMISSED, owner);
  } catch {}
}
