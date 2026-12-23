"use client";

import { useMemo, useState, useTransition } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { createFlag, setFlagPilot, setFlagStage } from "@/lib/platform/actions";
import { flagSchema } from "@/lib/platform/schemas";
import { cn } from "@/lib/utils";

const STAGES = ["off", "pilot", "general", "retired"] as const;
type Stage = (typeof STAGES)[number];
export type ApiFlag = { key: string; description: string; stage: string; pilotIds: string[] };
type School = { id: string; name: string };

/** Feature flags wired to the platform API: stage and pilot schools save on each change. */
export function ApiFlags({ flags, schools }: { flags: ApiFlag[]; schools: School[] }) {
  const t = getT();
  return (
    <div className="flex flex-col gap-4">
      <NewFlag />
      {flags.length === 0 ? (
        <Card>
          <p className="text-sm">{t("platform.flags.none")}</p>
        </Card>
      ) : (
        <ul className="flex flex-col gap-4">
          {flags.map((f) => (
            <li key={f.key}>
              <FlagCard flag={f} schools={schools} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewFlag() {
  const t = getT();
  const schema = useMemo(() => flagSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(createFlag, schema);
  return (
    <Card>
      <CardTitle>{t("platform.flags.new")}</CardTitle>
      <CardDescription>{t("platform.flags.newHint")}</CardDescription>
      <form action={formAction} onSubmit={onSubmit} noValidate className="mt-3 flex flex-col gap-3 md:max-w-lg">
        <FormAlert message={formError} />
        <AuthInput name="key" label={t("platform.flags.key")} defaultValue={state.values?.key} error={errors.key} hint="attendance_qr_checkin" autoCapitalize="none" spellCheck={false} autoComplete="off" />
        <AuthInput name="description" label={t("platform.flags.description")} defaultValue={state.values?.description} error={errors.description} autoComplete="off" />
        <Button type="submit" variant="outline" className="w-full md:w-auto md:self-start" disabled={pending}>
          {t("platform.flags.create")}
        </Button>
      </form>
    </Card>
  );
}

function FlagCard({ flag, schools }: { flag: ApiFlag; schools: School[] }) {
  const t = getT();
  const [stage, setStage] = useState<string>(flag.stage);
  const [pilots, setPilots] = useState(flag.pilotIds);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const selectId = `stage-${flag.key}`;

  const changeStage = (next: Stage) => {
    const before = stage;
    setError(null);
    setStage(next);
    start(async () => {
      const err = await setFlagStage(flag.key, next, "");
      if (err) {
        setError(err);
        setStage(before);
      }
    });
  };
  const togglePilot = (id: string) => {
    const on = !pilots.includes(id);
    const before = pilots;
    setError(null);
    setPilots(on ? [...pilots, id] : pilots.filter((p) => p !== id));
    start(async () => {
      const err = await setFlagPilot(flag.key, id, on);
      if (err) {
        setError(err);
        setPilots(before);
      }
    });
  };

  return (
    <Card aria-busy={pending}>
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
            value={stage}
            onChange={(e) => changeStage(e.target.value as Stage)}
            className="min-h-11 rounded-md border bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {t(`flags.stage.${s}`)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error ? (
        <p role="alert" className="mt-3 rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
          {error}
        </p>
      ) : null}
      <p className="mt-3 text-sm" aria-live="polite">
        {stage === "pilot" ? t("flags.summary.pilot", { count: String(pilots.length) }) : t(`flags.summary.${stage as Stage}`)}
      </p>

      {stage === "pilot" ? (
        <fieldset className="mt-3">
          <legend className="text-sm font-medium">{t("flags.pilotSchools")}</legend>
          {pilots.length === 0 ? (
            <p className="mt-1 text-sm text-red-800">{t("flags.pickPilot")}</p>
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
                  className={cn("min-h-11 rounded-full border px-3 text-sm", on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted")}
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
