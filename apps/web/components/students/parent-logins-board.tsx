"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FormAlert } from "@/components/auth/form-bits";
import { Pill } from "@/components/school/bits";
import { fullName } from "@/components/students/bits";
import { Confirm, LoginSlip, useLeaveWarning, type School, type Slip } from "@/components/students/login-bits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { runBatches, type BatchResult } from "@/lib/parent/batch";
import { loadParentLogins, makeParentLogins, type ParentLoginList } from "@/lib/students/batch-actions";

type Row = ParentLoginList["rows"][number];
type Done = { result: BatchResult; wasNew: boolean } | "lost" | "notSent";

const STATUSES = ["none", "never_signed_in", "active", "disabled", "blocked"] as const;
const TONE = { none: "muted", never_signed_in: "warn", active: "good", disabled: "warn", blocked: "warn" } as const;
const canTick = (r: Row) => r.status === "none" || r.status === "never_signed_in";
const newOnes = (rows: Row[]) => new Set(rows.filter((r) => r.status === "none").map((r) => r.guardian_id));
const childList = (r: Row) => r.children.map(fullName).join(", ");

/** One section's parents: tick, make logins in small requests, print the slips. */
export function ParentLoginsBoard({ sectionId, initial, school }: { sectionId: string; initial: ParentLoginList; school: School }) {
  const t = getT();
  const [list, setList] = useState(initial);
  const [ticked, setTicked] = useState(() => newOnes(initial.rows));
  const [done, setDone] = useState<Record<string, Done>>({});
  const [slips, setSlips] = useState<Record<string, Slip>>({}); // passwords: in memory only
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState("");
  const [ask, setAsk] = useState<"make" | "clear" | null>(null);
  const [reloading, setReloading] = useState(false);
  const running = useRef(false); // a second tap must not send twice
  const report = useRef<HTMLDivElement>(null);
  const ran = useRef(false);

  const busy = progress !== null;
  const slipList = Object.values(slips);
  useLeaveWarning(busy || slipList.length > 0);

  const chosen = list.rows.filter((r) => ticked.has(r.guardian_id) && canTick(r) && !done[r.guardian_id]);
  const fresh = chosen.filter((r) => r.status === "none").length;
  const klass = t("pp.class", { class: list.class_name, section: list.section_name });
  const unanswered = Object.values(done).filter((d) => d === "lost").length;

  // Make logins is pressed at the bottom of a long list: bring the progress, then the result, on screen.
  useEffect(() => {
    if (ran.current) report.current?.scrollIntoView({ block: "start" });
  }, [busy]);

  const make = async () => {
    if (running.current || chosen.length === 0) return;
    running.current = true;
    ran.current = true;
    setAsk(null);
    setError("");
    const rows = new Map(chosen.map((r) => [r.guardian_id, r]));
    let finished = 0;
    setProgress({ done: 0, total: chosen.length });
    const outcome = await runBatches(
      chosen.map((r) => ({ guardian_id: r.guardian_id, seen_valid_until: r.valid_until })),
      (batch) => makeParentLogins(sectionId, batch),
      {
        onResults: (results) => {
          finished += results.length;
          setProgress({ done: finished, total: rows.size });
          setDone((before) => ({ ...before, ...Object.fromEntries(results.map((x) => [x.guardian_id, { result: x, wasNew: rows.get(x.guardian_id)?.status === "none" }])) }));
          setSlips((before) => {
            const next = { ...before };
            for (const x of results) {
              const row = rows.get(x.guardian_id);
              if (x.outcome !== "issued" || !row || !x.username || !x.temporary_password || !x.valid_until) continue;
              next[x.guardian_id] = { guardian: fullName(row), children: `${childList(row)} (${klass})`, username: x.username, password: x.temporary_password, validUntil: x.valid_until };
            }
            return next;
          });
        },
      },
    );
    const mark = (ids: string[], as: "lost" | "notSent") => Object.fromEntries(ids.map((id) => [id, as]));
    setDone((before) => ({ ...before, ...mark(outcome.lost, "lost"), ...mark(outcome.notSent, "notSent") }));
    if (outcome.stopped) setError(outcome.stopped.kind === "stop" ? outcome.stopped.error : t(outcome.stopped.kind === "busy" ? "plb.err.busy" : "plb.err.lost"));
    setProgress(null);
    running.current = false;
  };

  const reload = async () => {
    if (running.current) return;
    running.current = true;
    setReloading(true);
    setError("");
    try {
      const r = await loadParentLogins(sectionId);
      if (r.kind === "ok") {
        setList(r.list);
        setTicked(newOnes(r.list.rows));
        setDone({});
      } else setError(r.error);
    } catch {
      setError(t("sch.err.unavailable"));
    }
    setReloading(false);
    running.current = false;
  };

  const toggle = (id: string) =>
    setTicked((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const results = Object.values(done).flatMap((d) => (typeof d === "string" ? [] : [d.result]));
  const issued = results.filter((r) => r.outcome === "issued").length;

  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-wrap gap-2 text-sm" aria-label={t("plb.counts")}>
        {STATUSES.map((s) => (
          <li key={s}>
            <Pill tone={TONE[s]}>
              {t(`plb.status.${s}`)}: {list.counts[s] ?? 0}
            </Pill>
          </li>
        ))}
      </ul>

      <div ref={report} className="flex flex-col gap-3">
        {busy ? (
          <p role="status" className="font-medium">
            {t("plb.progress", { done: String(progress.done), total: String(progress.total) })}
          </p>
        ) : results.length > 0 ? (
          <p role="status" className="font-medium">
            {t("plb.summary", { made: String(issued), skipped: String(results.length - issued) })}
          </p>
        ) : null}
        <FormAlert message={error} />
        {unanswered > 0 && !busy ? <p className="text-sm">{t("plb.noAnswerRows", { count: String(unanswered) })}</p> : null}
        {slipList.length > 0 && !busy ? (
          <Card className="flex flex-col gap-2 border-2 border-primary" data-testid="slips">
            <p className="font-semibold">{t("plb.slips.ready", { count: String(slipList.length) })}</p>
            <p className="text-sm text-muted-foreground">{t("plb.slips.note")}</p>
            <Button type="button" onClick={() => window.print()}>
              {t("plb.slips.print")}
            </Button>
            {ask === "clear" ? (
              <Confirm
                text={t("plb.slips.clearAsk")}
                yes={t("plb.slips.clearYes")}
                onYes={() => {
                  setSlips({});
                  setAsk(null);
                }}
                onNo={() => setAsk(null)}
              />
            ) : (
              <Button type="button" variant="ghost" onClick={() => setAsk("clear")}>
                {t("plb.slips.clear")}
              </Button>
            )}
          </Card>
        ) : null}
        {Object.keys(done).length > 0 && !busy ? (
          <Button type="button" variant="outline" disabled={reloading} onClick={() => void reload()}>
            {reloading ? t("sch.saving") : t("plb.reload")}
          </Button>
        ) : null}
      </div>

      {list.rows.length === 0 ? <p className="text-sm text-muted-foreground">{t("plb.empty")}</p> : null}
      <ul className="flex flex-col gap-2 [overflow-wrap:anywhere]">
        {list.rows.map((r) => {
          const d = done[r.guardian_id];
          const name = fullName(r);
          // A login just made has not been signed into yet, whatever the list said when it was loaded.
          const status = d && typeof d !== "string" && d.result.outcome === "issued" ? "never_signed_in" : r.status;
          const body = (
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <bdi className="min-w-0 font-semibold">{name}</bdi>
                <Pill tone={TONE[status]}>{t(`plb.status.${status}`)}</Pill>
              </span>
              <span className="block text-muted-foreground">{childList(r)}</span>
              {r.blocked_reason ? <span className="block">{t(`plb.why.${r.blocked_reason}`)}</span> : null}
              {r.status === "never_signed_in" && !d ? <span className="block">{t("plb.replaces")}</span> : null}
              {d ? (
                <span className="block font-medium" data-testid="row-result">
                  {d === "lost"
                    ? t("plb.result.lost")
                    : d === "notSent"
                      ? t("plb.result.notSent")
                      : d.result.outcome === "issued"
                        ? t(d.wasNew ? "plb.result.created" : "plb.result.replaced", { name: d.result.username ?? "" })
                        : t(`plb.skip.${d.result.reason ?? "changed"}`)}
                </span>
              ) : null}
            </span>
          );
          return (
            <li key={r.guardian_id} className="rounded-lg border text-sm">
              {canTick(r) && !d ? (
                <label className="flex min-h-11 cursor-pointer items-start gap-3 p-3">
                  <input type="checkbox" className="mt-0.5 size-6 shrink-0 accent-primary" checked={ticked.has(r.guardian_id)} disabled={busy} onChange={() => toggle(r.guardian_id)} aria-label={name} />
                  {body}
                </label>
              ) : (
                <div className="flex p-3">{body}</div>
              )}
            </li>
          );
        })}
      </ul>

      {list.rows.some(canTick) ? (
        // Stays in thumb reach: a full class is several screens long.
        <div className="sticky bottom-0 -mx-4 flex flex-col border-t bg-background px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:-mx-6 md:px-6">
          {ask === "make" ? (
            <Confirm text={t("plb.ask", { fresh: String(fresh), replaced: String(chosen.length - fresh) })} yes={t("plb.ask.yes")} onYes={() => void make()} onNo={() => setAsk(null)} />
          ) : (
            <Button type="button" disabled={busy || reloading || chosen.length === 0} aria-busy={busy} onClick={() => setAsk("make")}>
              {busy ? t("sch.creating") : t("plb.make", { count: String(chosen.length) })}
            </Button>
          )}
        </div>
      ) : null}

      {slipList.length > 0
        ? createPortal(
            <div className="print-slip print-sheet">
              {slipList.map((s) => (
                <LoginSlip key={s.username} school={school} slip={s} />
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
