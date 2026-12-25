import Link from "next/link";
import type { components } from "@fss/api-client";
import { DiscountDecision } from "@/components/fee-desk/discount-decision";
import { rupees } from "@/components/fee-desk/line";
import { Pill } from "@/components/school/bits";
import { formatDateTime, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";

export type DiscountItem = components["schemas"]["Discount"];

export function discountValueText(d: Pick<DiscountItem, "type" | "value">): string {
  const t = getT();
  if (d.type === "percent") return t("fd.disc.percentOff", { value: String(d.value) });
  if (d.type === "fixed") return t("fd.disc.fixedOff", { amount: rupees(d.value ?? 0) });
  return t("fd.disc.type.waiver");
}

const TONE = { pending: "warn", approved: "good", rejected: "muted", ended: "muted" } as const;

/** One discount with its history and the actions the API allows this user. */
export function DiscountCard({
  d,
  showStudent,
  canApprove,
  list,
}: {
  d: DiscountItem;
  showStudent?: boolean;
  /** The user holds fees.approve. */
  canApprove: boolean;
  /** Set on the discounts list, so it reopens there after a decision. */
  list?: { tab: string; student?: string };
}) {
  const t = getT();
  const months = d.first_period === d.last_period ? formatMonth(d.first_period) : t("fd.disc.months", { first: formatMonth(d.first_period), last: formatMonth(d.last_period) });
  const by = (key: "asked" | "approved" | "rejected" | "ended", name: string, at: string | null) =>
    t(`fd.disc.by.${key}`, { name, time: at ? formatDateTime(at) : "" });
  return (
    <article aria-label={`${d.student_name}: ${d.fee_head_name}, ${discountValueText(d)}`} className="flex flex-col gap-2 rounded-xl border bg-card p-3 text-sm shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 break-words text-base font-semibold">
          {d.fee_head_name}: {discountValueText(d)}
        </p>
        <Pill tone={TONE[d.status]}>{t(`fd.disc.status.${d.status}`)}</Pill>
      </div>
      {showStudent ? (
        <p>
          <Link href={`/admin/fees/students/${d.student_id}`} className="inline-flex min-h-11 items-center break-words font-medium underline">
            {d.student_name}
          </Link>
          <span className="block break-words text-xs text-muted-foreground">
            {d.admission_no}
            {d.class_name ? ` · ${d.class_name} - ${d.section_name}` : ""}
          </span>
        </p>
      ) : null}
      <p>{months}</p>
      {/* The reasons come as null to people who may not see them (RULES R11.2). */}
      {d.reason ? <p className="break-words">{t("fd.disc.reasonLine", { reason: d.reason })}</p> : null}
      <p className="break-words text-xs text-muted-foreground">{by("asked", d.requested_by_name, d.requested_at)}</p>
      {d.status === "rejected" ? (
        <p className="break-words text-xs text-muted-foreground">
          {[by("rejected", d.decided_by_name ?? "", d.decided_at), d.decision_reason].filter(Boolean).join(" · ")}
        </p>
      ) : d.decided_by_name ? (
        <p className="break-words text-xs text-muted-foreground">
          {[by("approved", d.decided_by_name, d.decided_at), d.decision_reason].filter(Boolean).join(" · ")}
        </p>
      ) : d.decided_at ? (
        <p className="text-xs text-muted-foreground">{t("fd.disc.automatic")}</p>
      ) : null}
      {d.ended_at ? (
        <p className="break-words text-xs text-muted-foreground">
          {[by("ended", d.ended_by_name ?? "", d.ended_at), d.end_reason].filter(Boolean).join(" · ")}
        </p>
      ) : null}
      {d.held ? <p className="rounded-md bg-warning px-3 py-2 text-warning-foreground">{t("fd.disc.heldNote")}</p> : null}
      {d.status === "pending" && !d.can_decide ? (
        <p className="rounded-md bg-muted px-3 py-2">{t(!canApprove ? "fd.disc.waiting" : d.is_own ? "fd.disc.cannotOwn" : "fd.disc.cannotBranch")}</p>
      ) : null}
      {d.can_decide || d.can_end ? <DiscountDecision key={d.status} id={d.id} decide={d.can_decide} end={d.can_end} pendingRequest={d.status === "pending"} list={list} /> : null}
    </article>
  );
}
