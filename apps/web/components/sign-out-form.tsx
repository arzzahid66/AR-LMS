"use client";

import { startTransition, useRef, type FormEvent, type ReactNode } from "react";
import { clearAllAttempts, hasAttempt } from "@/lib/fee-desk/attempt";
import { getT } from "@/lib/i18n";
import { endPhone, markSigningOut, pushSupported } from "@/lib/parent/push";

/**
 * A sign-out button's form: forgets what this tab kept for the signed-in user. `owner` (school and user, API
 * mode) asks first when a payment of theirs still has no answer. Parent alerts on this phone end here too
 * (M3): the browser drops them first, so it works when the server is down or the session has expired.
 */
export function SignOutForm({ action, owner, children }: { action: (formData: FormData) => Promise<void>; owner?: string; children: ReactNode }) {
  const leaving = useRef(false);
  const onSubmit = (event: FormEvent) => {
    // Without network the sign-out never leaves the browser: say so, someone else may use this phone next.
    if (!navigator.onLine) {
      event.preventDefault();
      markSigningOut();
      void endPhone(); // the phone may be handed over anyway
      return window.alert(getT()("shell.signOutOffline"));
    }
    if (owner && hasAttempt(owner) && !window.confirm(getT()("fd.pending.signOutConfirm"))) return event.preventDefault();
    clearAllAttempts();
    if (!pushSupported()) return;
    event.preventDefault();
    if (leaving.current) return;
    leaving.current = true;
    markSigningOut();
    const data = new FormData(event.currentTarget as HTMLFormElement);
    void endPhone().then((endpoint) => {
      if (endpoint) data.set("push_endpoint", endpoint);
      startTransition(async () => {
        try {
          await action(data);
        } finally {
          leaving.current = false;
        }
      });
    });
  };
  return (
    <form action={action} onSubmit={onSubmit}>
      {children}
    </form>
  );
}
