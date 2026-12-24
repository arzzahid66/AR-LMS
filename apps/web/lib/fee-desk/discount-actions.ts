"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { discountSchema, readPercent, type DiscountInput } from "@/lib/fee-desk/discount";
import { feeErrorKey } from "@/lib/fee-desk/errors";
import { writeMessage } from "@/lib/fee-desk/message";
import { getT } from "@/lib/i18n";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { isApiMode } from "@/lib/tenant";

// Discount server actions (API mode only). The API checks permissions, branch scope, the school's limit,
// that nobody decides their own request, and overlaps.

const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};

async function requireApiMode() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

const refresh = () => revalidatePath("/admin/fees", "layout");

export type CreateResult = { ok: true; status: "approved" | "pending" } | { ok: false; error: string };

export async function createDiscount(input: DiscountInput): Promise<CreateResult> {
  await requireApiMode();
  const parsed = discountSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: getT()("sch.err.generic") };
  const r = await scall((c) => c.POST("/api/v1/fees/discounts", { body: parsed.data, signal: signal() }));
  if (r.kind !== "ok") return { ok: false, error: writeMessage(r) };
  refresh();
  return { ok: true, status: r.data.status === "approved" ? "approved" : "pending" };
}

const DECISIONS = ["approve", "reject", "end"] as const;
const TABS = ["pending", "active", "all"];

/** Approve, reject or end. On the discounts list the page is reopened with a confirmation. */
export async function decideDiscount(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const id = field(fd, "id");
  const decision = DECISIONS.find((d) => d === field(fd, "decision"));
  const reason = field(fd, "reason").trim();
  if (!UUID_RE.test(id) || !decision) return { error: t("sch.err.generic") };
  if (!reason || reason.length > 500) return { error: t("fd.err.reason"), values: { reason } };
  const init = { params: { path: { discount_id: id } }, body: { reason }, signal: signal() };
  const r = await scall((c) =>
    decision === "approve"
      ? c.POST("/api/v1/fees/discounts/{discount_id}/approve", init)
      : decision === "reject"
        ? c.POST("/api/v1/fees/discounts/{discount_id}/reject", init)
        : c.POST("/api/v1/fees/discounts/{discount_id}/end", init),
  );
  if (r.kind !== "ok") {
    const stale = r.kind === "invalid" && feeErrorKey(r.detail) === "fd.err.discountChanged";
    return { error: writeMessage(r), values: { reason }, stale };
  }
  refresh();
  const tab = field(fd, "tab");
  if (!TABS.includes(tab)) return { done: true };
  const student = field(fd, "student");
  redirect(`/admin/fees/discounts?tab=${tab}&done=${decision}${UUID_RE.test(student) ? `&student=${student}` : ""}`);
}

export async function saveDiscountLimit(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const text = field(fd, "limit_pct").trim();
  const limit = text === "0" ? 0 : readPercent(text);
  if (limit === null) return { fields: { limit_pct: t("fd.disc.limitError") }, values: { limit_pct: text } };
  const r = await scall((c) => c.PUT("/api/v1/fees/discount-settings", { body: { limit_pct: limit }, signal: signal() }));
  if (r.kind !== "ok") return { error: writeMessage(r), values: { limit_pct: text } };
  refresh();
  return { done: true, values: { limit_pct: String(limit) } };
}
