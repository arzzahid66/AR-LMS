"use client";

import { useActionState, useState } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { initialAuthState } from "@/lib/auth/form-state";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";
import { unlinkGuardian } from "@/lib/students/actions";

/** Takes one guardian off one student, after saying what that changes. */
export function UnlinkGuardian({ studentId, guardianId, guardian, child, primary, hasLogin }: { studentId: string; guardianId: string; guardian: string; child: string; primary: boolean; hasLogin: boolean }) {
  const t = getT();
  const [state, action, pending] = useActionState(keepOnFailure(unlinkGuardian, "pl.unlink.lost"), initialAuthState);
  const [asking, setAsking] = useState(false);
  return (
    <form action={action} onSubmit={() => setAsking(false)} className="flex flex-col gap-2 text-sm">
      <input type="hidden" name="student_id" value={studentId} />
      <input type="hidden" name="guardian_id" value={guardianId} />
      {asking ? (
        <div className="flex flex-col gap-2 rounded-md bg-warning p-2 text-warning-foreground">
          <p className="break-words">
            {[t("pl.unlink.ask", { guardian, child }), hasLogin ? t("pl.unlink.login", { child }) : "", primary ? t("pl.unlink.primary") : ""].filter(Boolean).join(" ")}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="submit" className="whitespace-normal">
              {t("pl.unlink.yes")}
            </Button>
            <Button type="button" variant="outline" className="text-foreground" onClick={() => setAsking(false)}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="ghost" className="self-start whitespace-normal text-start underline" disabled={pending} onClick={() => setAsking(true)}>
          {pending ? t("sch.saving") : t("pl.unlink", { guardian })}
        </Button>
      )}
      <FormAlert message={state.error} />
    </form>
  );
}
