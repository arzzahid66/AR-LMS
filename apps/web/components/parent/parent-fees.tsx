"use client";

import { FeeStatusBadge } from "@/components/admin/badges";
import { useSchoolStore } from "@/components/admin/school-store";
import { ChildSwitcher, useChild } from "@/components/parent/child-switcher";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { carriedChallans, challanPaid, challanStatus, challanStudentId, challanTotal } from "@/lib/fees";
import { formatDate, formatDateTime, formatMonth } from "@/lib/format";
import { getT } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { fullName } from "@/lib/school";

/** Read-only challans and receipts for the selected child. No pay button yet (online payment is Phase 2). */
export function ParentFees() {
  const t = getT();
  const { data } = useSchoolStore();
  const child = useChild();
  const challans = child
    ? data.challans.filter((c) => challanStudentId(data, c.id) === child.id).sort((a, b) => b.period.localeCompare(a.period))
    : [];

  return (
    <div className="flex flex-col gap-4">
      <ChildSwitcher />
      {child ? (
        <>
          <h1 className="text-xl font-semibold">{t("parent.feesOf", { name: fullName(child) })}</h1>
          <p className="text-sm text-muted-foreground">{t("parent.payAtSchool")}</p>
          {challans.length === 0 ? (
            <Card>
              <CardDescription>{t("parent.noChallans")}</CardDescription>
            </Card>
          ) : (
            <ul className="flex flex-col gap-3">
              {challans.map((c) => {
                const total = challanTotal(data, c.id);
                const paid = challanPaid(data, c.id);
                const carried = carriedChallans(data, c.id).filter((x) => x.balance > 0);
                const allocations = data.allocations.filter((a) => a.challan_id === c.id);
                return (
                  <li key={c.id}>
                    <Card className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle>{formatMonth(c.period)}</CardTitle>
                        <FeeStatusBadge status={challanStatus(data, c, data.today)} />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {c.challan_no} · {t("fees.due", { date: formatDate(c.due_date) })}
                      </p>
                      <dl className="grid grid-cols-3 gap-2 text-sm">
                        <Amount label={t("fees.total")} value={total} />
                        <Amount label={t("fees.col.paid")} value={paid} />
                        <Amount label={t("fees.balance")} value={total - paid} strong />
                      </dl>
                      {carried.length > 0 ? (
                        <p className="text-sm">
                          {t("parent.alsoDue", {
                            list: carried.map((x) => `${formatMonth(x.challan.period)} ${formatRupees(x.balance)}`).join(", "),
                          })}
                        </p>
                      ) : null}
                      {allocations.length > 0 ? (
                        <div>
                          <p className="text-sm font-medium">{t("parent.receipts")}</p>
                          <ul className="divide-y text-sm">
                            {allocations.map((a) => {
                              const p = data.payments.find((x) => x.id === a.payment_id)!;
                              return (
                                <li key={`${a.payment_id}-${a.challan_id}`} className="flex justify-between gap-3 py-1.5">
                                  <span className="min-w-0">
                                    {p.receipt_no} · {t(`method.${p.method}`)}
                                    <span className="block text-xs text-muted-foreground">
                                      {formatDateTime(p.received_at)}
                                      {p.reverses_payment_id ? ` · ${t("parent.reversal")}` : ""}
                                    </span>
                                  </span>
                                  <span className="shrink-0 tabular-nums" dir="ltr">
                                    {formatRupees(a.amount_minor)}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ) : null}
                    </Card>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      ) : null}
    </div>
  );
}

function Amount({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={strong ? "font-semibold tabular-nums" : "tabular-nums"} dir="ltr">
        {formatRupees(value)}
      </dd>
    </div>
  );
}
