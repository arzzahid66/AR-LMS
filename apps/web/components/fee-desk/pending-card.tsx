"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { FormAlert } from "@/components/auth/form-bits";
import { Line } from "@/components/fee-desk/line";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { refreshPaidToday } from "@/lib/fee-desk/actions";
import type { Attempt } from "@/lib/fee-desk/attempt";
import { formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";

/**
 * A payment with no answer. Today's payments are loaded again each time this shows (and when the tab comes back),
 * and the buttons wait for that: the cashier may have taken the money another way meanwhile.
 */
export function PendingCard({
  attempt,
  sending,
  error,
  onSend,
  onForget,
}: {
  attempt: Attempt;
  sending: boolean;
  error: string;
  onSend: () => void;
  onForget: () => void;
}) {
  const t = getT();
  const card = useRef<HTMLDivElement>(null);
  const [list, setList] = useState<"loading" | "fresh" | "old">("loading");
  const [, startLoading] = useTransition();

  useEffect(() => {
    const load = () => {
      setList("loading");
      startLoading(async () => {
        try {
          setList((await refreshPaidToday()) ? "fresh" : "old");
        } catch (e) {
          unstable_rethrow(e); // redirect to login
          setList("old"); // no connection
        }
      });
    };
    const back = () => {
      if (document.visibilityState === "visible") load();
    };
    load();
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);

  // It can appear below the fold on a small phone, and grows when a message is added.
  // Braces matter: newer browsers return a promise here, which React would take for a cleanup.
  useEffect(() => {
    card.current?.scrollIntoView({ block: "nearest" });
  }, [list, error]);

  const waiting = sending || list === "loading";
  const forget = () => {
    if (window.confirm(t("fd.pending.forgetConfirm"))) onForget();
  };

  return (
    <Card ref={card} role="region" aria-label={t("fd.pending.title")} className="flex flex-col gap-2">
      <CardTitle>{t("fd.pending.title")}</CardTitle>
      <p className="text-sm">{attempt.made_at ? t("fd.pending.madeAt", { time: formatDateTime(attempt.made_at) }) : t("fd.pending.noTime")}</p>
      <dl className="flex flex-col gap-1">
        <Line label={t("fd.collect.receiving", { method: t(`fd.method.${attempt.method}`) })} value={formatRupees(attempt.amount_minor)} strong />
        {attempt.reference ? <Line label={t("collect.reference")} value={attempt.reference} /> : null}
      </dl>
      <FormAlert message={error} />
      {list === "old" ? (
        <p role="status" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
          {t("fd.pending.oldList")}
        </p>
      ) : null}
      <p className="text-sm font-medium">{t("fd.pending.hint")}</p>
      <Link href={`/admin/fees/students/${attempt.student_id}`} className="inline-flex min-h-11 items-center text-sm underline">
        {t("fd.receipt.history")}
      </Link>
      <Button type="button" className="whitespace-normal" disabled={waiting} onClick={onSend}>
        {sending ? t("sch.saving") : list === "loading" ? t("fd.pending.loading") : t("fd.pending.check")}
      </Button>
      <Button type="button" variant="outline" className="whitespace-normal" disabled={waiting} onClick={forget}>
        {t("fd.pending.forget")}
      </Button>
    </Card>
  );
}
