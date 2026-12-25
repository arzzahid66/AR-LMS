"use client";

import { useState } from "react";
import type { components } from "@fss/api-client";
import { Pill } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type Child = components["schemas"]["ParentChild"];

const nameOf = (c: Child) => [c.first_name, c.last_name].filter(Boolean).join(" ");

/** Pick a child, see the class. The list holds only this parent's linked children. */
export function ApiChildren({ items }: { items: Child[] }) {
  const t = getT();
  const [id, setId] = useState(items[0]?.id);
  const child = items.find((c) => c.id === id) ?? items[0];
  if (!child) {
    return (
      <Card>
        <CardTitle>{t("parent.noChildTitle")}</CardTitle>
        <CardDescription>{t("parent.noChildBody")}</CardDescription>
      </Card>
    );
  }
  const klass = child.class_name ? t("pp.class", { class: child.class_name, section: child.section_name ?? "" }) : null;
  return (
    <div className="flex max-w-md flex-col gap-4 [overflow-wrap:anywhere]">
      {items.length > 1 ? (
        <div role="group" aria-label={t("parent.chooseChild")} className="flex flex-wrap gap-2">
          {items.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={c.id === child.id}
              onClick={() => setId(c.id)}
              className={cn("min-h-11 rounded-xl border px-4 py-2 text-sm font-semibold", c.id === child.id ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted")}
            >
              <bdi>{nameOf(c)}</bdi>
            </button>
          ))}
        </div>
      ) : null}
      <Card className="flex flex-col gap-3" data-testid="child-card">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle>
            <bdi>{nameOf(child)}</bdi>
          </CardTitle>
          {child.status === "active" ? null : <Pill tone="warn">{t(`acd.status.${child.status}`)}</Pill>}
        </div>
        <p className="text-base font-medium">{klass ?? t("pp.noClass")}</p>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">{t("pp.admissionNo")}</dt>
            <dd className="font-medium">{child.admission_no}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("pp.campus")}</dt>
            <dd className="font-medium">{child.branch_name}</dd>
          </div>
        </dl>
        {child.status === "active" ? null : <p className="text-sm text-muted-foreground">{t(`pp.status.${child.status}`)}</p>}
      </Card>
    </div>
  );
}
