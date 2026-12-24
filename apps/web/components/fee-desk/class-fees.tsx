"use client";

import { useState } from "react";
import type { components } from "@fss/api-client";
import { ClassFeesForm } from "@/components/fee-desk/setup-forms";
import { CardDescription } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";

/**
 * One class on the setup page. Its fees are built only when it is first opened: a form per class made the
 * page huge (140 classes x 111 heads). Once built it stays, so closing keeps what was typed.
 */
export function ClassFees({
  cls,
  heads,
  manage,
}: {
  cls: components["schemas"]["ClassFees"];
  heads: components["schemas"]["FeeHead"][]; // the same list for every class, so it is sent once
  manage: boolean;
}) {
  const t = getT();
  const [opened, setOpened] = useState(false);
  const set = new Map(cls.items.map((i) => [i.fee_head_id, i.amount_minor]));
  // Saving replaces the whole list, so a switched-off head that still has an amount stays in the form.
  const shown = opened ? heads.filter((h) => h.is_active || set.has(h.id)) : [];
  return (
    <details
      // Also covers a class opened before the page's script had loaded (no toggle event then).
      ref={(el) => {
        if (el?.open) setOpened(true);
      }}
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
      className="rounded-xl border bg-card p-3"
    >
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2 font-semibold">
        <span className="min-w-0 break-words">{cls.class_name}</span>
        <span className="text-sm font-normal text-muted-foreground">{t("fd.setup.headCount", { count: String(set.size) })}</span>
      </summary>
      {!opened ? null : manage && cls.editable && shown.length > 0 ? (
        <ClassFeesForm classId={cls.class_id} className={cls.class_name} heads={shown.map((h) => ({ id: h.id, name: h.name, frequency: h.frequency, amount_minor: set.get(h.id) ?? null }))} />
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
}
