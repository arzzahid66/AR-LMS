"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { useSchoolStore } from "@/components/admin/school-store";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { fullName, sectionLabel } from "@/lib/school";
import { cn } from "@/lib/utils";
import type { Student } from "@/mocks/school-types";

// The selected child, kept while the parent moves between Home, Attendance and Fees.
const ChildContext = createContext<{ childId: string | undefined; setChildId: (id: string) => void } | null>(null);

export function ChildProvider({ children }: { children: ReactNode }) {
  const { data } = useSchoolStore();
  const [childId, setChildId] = useState(data.students[0]?.id);
  return <ChildContext.Provider value={{ childId, setChildId }}>{children}</ChildContext.Provider>;
}

/** The selected child (the parent's data holds only their own children). */
export function useChild(): Student | undefined {
  const ctx = useContext(ChildContext);
  const { data } = useSchoolStore();
  return data.students.find((s) => s.id === ctx?.childId) ?? data.students[0];
}

/** Chips at the top of each parent page; hidden with one child. Renders an empty state with none. */
export function ChildSwitcher() {
  const t = getT();
  const ctx = useContext(ChildContext);
  const { data } = useSchoolStore();
  const current = useChild();
  if (data.students.length === 0) {
    return (
      <Card>
        <CardTitle>{t("parent.noChildTitle")}</CardTitle>
        <CardDescription>{t("parent.noChildBody")}</CardDescription>
      </Card>
    );
  }
  if (data.students.length === 1) return null;
  return (
    <div role="group" aria-label={t("parent.chooseChild")} className="flex gap-2 overflow-x-auto pb-1">
      {data.students.map((s) => {
        const on = s.id === current?.id;
        return (
          <button
            key={s.id}
            type="button"
            aria-pressed={on}
            onClick={() => ctx?.setChildId(s.id)}
            className={cn(
              "flex min-h-11 shrink-0 flex-col justify-center rounded-xl border px-3 py-1 text-start",
              on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
            )}
          >
            <span className="text-sm font-semibold">{fullName(s)}</span>
            <span className={cn("text-xs", on ? "opacity-90" : "text-muted-foreground")}>{sectionLabel(data, s.section_id)}</span>
          </button>
        );
      })}
    </div>
  );
}
