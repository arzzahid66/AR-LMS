"use client";

import type { FormEvent, ReactNode } from "react";
import { clearAllAttempts, hasAttempt } from "@/lib/fee-desk/attempt";
import { getT } from "@/lib/i18n";

/**
 * A sign-out button's form: forgets what this tab kept for the signed-in user. `owner` (school and user, API
 * mode) asks first when a payment of theirs still has no answer.
 */
export function SignOutForm({ action, owner, children }: { action: () => Promise<void>; owner?: string; children: ReactNode }) {
  const onSubmit = (event: FormEvent) => {
    // Without network the sign-out never leaves the browser: say so, someone else may use this phone next.
    if (!navigator.onLine) {
      event.preventDefault();
      return window.alert(getT()("shell.signOutOffline"));
    }
    if (owner && hasAttempt(owner) && !window.confirm(getT()("fd.pending.signOutConfirm"))) return event.preventDefault();
    clearAllAttempts();
  };
  return (
    <form action={action} onSubmit={onSubmit}>
      {children}
    </form>
  );
}
