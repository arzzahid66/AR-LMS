import type { components } from "@fss/api-client";
import { DiscountCard } from "@/components/fee-desk/discount-card";
import { DiscountForm, type HeadChoice } from "@/components/fee-desk/discount-form";
import { Card, CardDescription } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import type { Me } from "@/lib/auth/api";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

/** The discounts part of a student's fee page. */
export async function StudentDiscounts({ student, me }: { student: components["schemas"]["StudentFees"]; me: Me }) {
  const t = getT();
  const get = { cache: "no-store" as const, signal: signal() };
  const id = student.student_id;
  const ask = can(me.permissions, "fees.waive");
  const list = await scall((c) => c.GET("/api/v1/fees/discounts", { ...get, params: { query: { student_id: id, page_size: 200 } } }));

  let form = null;
  if (ask) {
    const [heads, classes, settings, today, detail] = await Promise.all([
      scall((c) => c.GET("/api/v1/fees/heads", get)),
      scall((c) => c.GET("/api/v1/fees/structures", get)),
      scall((c) => c.GET("/api/v1/fees/discount-settings", get)),
      scall((c) => c.GET("/api/v1/fees/collections/today", get)),
      // The class id comes from the student record (students.view); without it the class fee is unknown.
      scall((c) => c.GET("/api/v1/students/{student_id}", { ...get, params: { path: { student_id: id } } })),
    ]);
    if (heads.kind === "ok" && settings.kind === "ok" && today.kind === "ok") {
      const classId = detail.kind === "ok" ? detail.data.enrollment?.class_id : undefined;
      const fees = classes.kind === "ok" ? classes.data.find((c) => c.class_id === classId) : undefined;
      const choices: HeadChoice[] = heads.data
        .filter((h) => h.is_active)
        .map((h) => ({ id: h.id, name: h.name, charge: fees ? (fees.items.find((i) => i.fee_head_id === h.id)?.amount_minor ?? null) : undefined }))
        // Heads the class pays come first.
        .sort((a, b) => Number(Boolean(b.charge)) - Number(Boolean(a.charge)));
      form = <DiscountForm studentId={id} heads={choices} limitPct={settings.data.limit_pct} month={today.data.date.slice(0, 7)} />;
    } else {
      form = (
        <Card role="alert">
          <CardDescription>{t("fd.disc.formUnavailable")}</CardDescription>
        </Card>
      );
    }
  }

  return (
    <section aria-label={t("fd.disc.title")} className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">{t("fd.disc.title")}</h2>
      {list.kind !== "ok" ? (
        <Card role="alert">
          <CardDescription>{t("sch.loadFailed.body")}</CardDescription>
        </Card>
      ) : list.data.items.length === 0 ? (
        <Card>
          <CardDescription>{t("fd.disc.noneForStudent")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.data.items.map((d) => (
            <li key={d.id}>
              <DiscountCard d={d} canApprove={can(me.permissions, "fees.approve")} />
            </li>
          ))}
        </ul>
      )}
      {form}
    </section>
  );
}
