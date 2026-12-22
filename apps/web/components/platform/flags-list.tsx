"use client";

import { useState } from "react";
import { Card, CardDescription } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FLAG_STAGES, type FeatureFlag, type FlagStage } from "@/mocks/platform";

export type FlagRow = FeatureFlag & { pilotTenantIds: string[] };
type School = { id: string; name: string };

/** Feature flags with stage and pilot schools. Changes are local state only (prototype). */
export function FlagsList({ flags, schools }: { flags: FlagRow[]; schools: School[] }) {
  const [rows, setRows] = useState(flags);
  const update = (key: string, change: Partial<FlagRow>) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...change } : r)));

  return (
    <ul className="flex flex-col gap-4">
      {rows.map((flag) => (
        <li key={flag.key}>
          <FlagCard flag={flag} schools={schools} onChange={(change) => update(flag.key, change)} />
        </li>
      ))}
    </ul>
  );
}

function FlagCard({ flag, schools, onChange }: { flag: FlagRow; schools: School[]; onChange: (c: Partial<FlagRow>) => void }) {
  const t = getT();
  const selectId = `stage-${flag.key}`;
  const pilots = flag.pilotTenantIds;
  const togglePilot = (id: string) =>
    onChange({ pilotTenantIds: pilots.includes(id) ? pilots.filter((p) => p !== id) : [...pilots, id] });

  return (
    <Card>
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <h2 className="break-all font-mono text-sm font-semibold">{flag.key}</h2>
          <CardDescription>{flag.description}</CardDescription>
        </div>
        <div className="flex flex-col gap-1 md:w-44 md:shrink-0">
          <label htmlFor={selectId} className="text-sm font-medium">
            {t("flags.stage")}
          </label>
          <select
            id={selectId}
            value={flag.stage}
            onChange={(e) => onChange({ stage: e.target.value as FlagStage })}
            className="min-h-11 rounded-md border bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {FLAG_STAGES.map((stage) => (
              <option key={stage} value={stage}>
                {t(`flags.stage.${stage}`)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <p className="mt-3 text-sm" aria-live="polite">
        {flag.stage === "pilot"
          ? t("flags.summary.pilot", { count: String(pilots.length) })
          : t(`flags.summary.${flag.stage}`)}
      </p>

      {flag.stage === "pilot" ? (
        <fieldset className="mt-3">
          <legend className="text-sm font-medium">{t("flags.pilotSchools")}</legend>
          {pilots.length === 0 ? (
            <p role="alert" className="mt-1 text-sm text-red-800">
              {t("flags.pickPilot")}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            {schools.map((s) => {
              const on = pilots.includes(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => togglePilot(s.id)}
                  className={cn(
                    "min-h-11 rounded-full border px-3 text-sm",
                    on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                  )}
                >
                  {on ? <span aria-hidden="true">✓ </span> : null}
                  {s.name}
                </button>
              );
            })}
          </div>
        </fieldset>
      ) : null}
    </Card>
  );
}
