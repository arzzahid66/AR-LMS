import { FeeProblem } from "@/components/fee-desk/bits";
import { ClassFeesForm, HeadForm } from "@/components/fee-desk/setup-forms";
import { ActionButton } from "@/components/school/action-button";
import { NoAccess, PageHeader, Pill } from "@/components/school/bits";
import { Card, CardDescription } from "@/components/ui/card";
import { setHeadActive } from "@/lib/fee-desk/actions";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

/** Fee heads (school-wide) and each class's fees for the current session. */
export async function ApiFeeSetupPage() {
  const t = getT();
  const me = await settingsUser("/admin/fees/setup");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  const get = { cache: "no-store" as const, signal: signal() };
  const [heads, classes] = await Promise.all([
    scall((c) => c.GET("/api/v1/fees/heads", get)),
    scall((c) => c.GET("/api/v1/fees/structures", get)),
  ]);
  if (heads.kind !== "ok") return <FeeProblem result={heads} />;
  if (classes.kind !== "ok") return <FeeProblem result={classes} />;
  const manage = can(me.permissions, "fees.manage");

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={t("fd.setup.title")} description={t("fd.setup.desc")} back={{ href: "/admin/fees", label: t("fd.backFees") }} />

      <h2 className="text-lg font-semibold">{t("fd.setup.heads")}</h2>
      {heads.data.length === 0 ? (
        <Card>
          <CardDescription>{t("fd.setup.noHeads")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {heads.data.map((h) => (
            <li key={h.id} className="flex flex-col gap-1 rounded-xl border bg-card p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words font-semibold">{h.name}</span>
                <Pill tone={h.is_active ? "good" : "muted"}>{h.is_active ? t("fd.setup.on") : t("fd.setup.off")}</Pill>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(`fd.freq.${h.frequency}`)} · {t(`fd.kind.${h.kind}`)}
              </p>
              {manage ? (
                <details>
                  <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium underline">{t("fd.setup.edit")}</summary>
                  <div className="flex flex-col gap-3 pt-2">
                    <HeadForm head={h} />
                    <ActionButton lostMessage="fd.err.noAnswer" action={setHeadActive} fields={{ head_id: h.id, active: h.is_active ? "0" : "1" }} label={h.is_active ? t("fd.setup.turnOff") : t("fd.setup.turnOn")} />
                  </div>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {manage ? (
        <Card>
          <HeadForm />
        </Card>
      ) : null}

      <h2 className="text-lg font-semibold">{t("fd.setup.classFees")}</h2>
      {classes.data.length === 0 ? (
        <Card>
          <CardDescription>{t("fd.setup.noClasses")}</CardDescription>
        </Card>
      ) : (
        classes.data.map((c) => {
          const set = new Map(c.items.map((i) => [i.fee_head_id, i.amount_minor]));
          // Saving replaces the whole list, so a switched-off head that still has an amount stays in the form.
          const shown = heads.data.filter((h) => h.is_active || set.has(h.id));
          return (
            <details key={c.class_id} className="rounded-xl border bg-card p-3">
              <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2 font-semibold">
                <span className="min-w-0 break-words">{c.class_name}</span>
                <span className="text-sm font-normal text-muted-foreground">{t("fd.setup.headCount", { count: String(set.size) })}</span>
              </summary>
              {manage && c.editable && shown.length > 0 ? (
                <ClassFeesForm classId={c.class_id} className={c.class_name} heads={shown.map((h) => ({ id: h.id, name: h.name, frequency: h.frequency, amount_minor: set.get(h.id) ?? null }))} />
              ) : set.size === 0 ? (
                <CardDescription>{t("fd.setup.notSet")}</CardDescription>
              ) : (
                <ul className="flex flex-col gap-1 pt-2 text-sm">
                  {shown
                    .filter((h) => set.has(h.id))
                    .map((h) => (
                      <li key={h.id} className="flex justify-between gap-2">
                        <span className="min-w-0 break-words">{h.name}</span>
                        <span className="tabular-nums">{formatRupees(set.get(h.id)!)}</span>
                      </li>
                    ))}
                </ul>
              )}
            </details>
          );
        })
      )}
    </div>
  );
}
