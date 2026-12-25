"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { components } from "@fss/api-client";
import type { AuthFormState } from "@/lib/auth/form-state";
import { sessionOwner } from "@/lib/auth/api";
import { readAmount } from "@/lib/fee-desk/amount";
import { feeErrorKey } from "@/lib/fee-desk/errors";
import { feeMessage, writeMessage } from "@/lib/fee-desk/message";
import { getT } from "@/lib/i18n";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";

// Fee server actions (API mode only). The API checks permissions, branch scope, amounts and the ledger
// rules; nothing here computes a paid status.

type S = components["schemas"];

const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};
const uuid = z.string().regex(UUID_RE);

async function requireApiMode() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

const refresh = () => revalidatePath("/admin/fees", "layout");
const generic = () => getT()("sch.err.generic");

// ---- fee heads and class fees -----------------------------------------------------------------

const headSchema = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(["primary", "additional"]),
  frequency: z.enum(["monthly", "quarterly", "annual", "one_time"]),
});

/** Create a head, or update it when the form carries `head_id`. */
export async function saveHead(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const raw = { name: field(fd, "name"), kind: field(fd, "kind"), frequency: field(fd, "frequency") };
  const parsed = headSchema.safeParse(raw);
  if (!parsed.success) return { fields: { name: getT()("fd.err.headName") }, values: raw };
  const id = field(fd, "head_id");
  if (id && !UUID_RE.test(id)) return { error: generic() };
  const r = await scall((c) =>
    id
      ? c.PATCH("/api/v1/fees/heads/{head_id}", { params: { path: { head_id: id } }, body: parsed.data, signal: signal() })
      : c.POST("/api/v1/fees/heads", { body: parsed.data, signal: signal() }),
  );
  if (r.kind !== "ok") return { error: writeMessage(r), values: raw };
  refresh();
  return { done: true };
}

export async function setHeadActive(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = field(fd, "head_id");
  if (!UUID_RE.test(id)) return { error: generic() };
  const is_active = field(fd, "active") === "1";
  const r = await scall((c) => c.PATCH("/api/v1/fees/heads/{head_id}", { params: { path: { head_id: id } }, body: { is_active }, signal: signal() }));
  if (r.kind !== "ok") return { error: writeMessage(r) };
  refresh();
  return { done: true };
}

/** The form has one `amount:<head id>` box per head; empty or 0 = not charged. */
export async function saveClassFees(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const classId = field(fd, "class_id");
  if (!UUID_RE.test(classId)) return { error: generic() };
  const values: Record<string, string> = {};
  const fields: Record<string, string> = {};
  const items: S["ClassFeeItem"][] = [];
  for (const [name, value] of fd.entries()) {
    if (!name.startsWith("amount:") || typeof value !== "string") continue;
    const head = name.slice("amount:".length);
    if (!UUID_RE.test(head)) return { error: generic() };
    values[name] = value;
    if (value.trim() === "") continue;
    const amount = readAmount(value, { allowZero: true });
    if (!amount.ok) fields[name] = t(`fd.amount.${amount.error}`);
    else if (amount.minor > 0) items.push({ fee_head_id: head, amount_minor: amount.minor });
  }
  if (Object.keys(fields).length > 0) return { fields, values };
  const r = await scall((c) => c.PUT("/api/v1/fees/structures/{class_id}", { params: { path: { class_id: classId } }, body: { items }, signal: signal() }));
  if (r.kind !== "ok") return { error: writeMessage(r), values };
  refresh();
  return { done: true, values };
}

// ---- challans ---------------------------------------------------------------------------------

const generateSchema = z.object({
  class_id: uuid,
  section_id: uuid.nullable(),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  due_date: z.iso.date(),
  extra_head_ids: z.array(uuid).max(50),
});
export type GenerateInput = z.infer<typeof generateSchema>;

export type PreviewResult = { ok: true; preview: S["Preview"] } | { ok: false; error: string };
export async function previewChallans(input: GenerateInput): Promise<PreviewResult> {
  await requireApiMode();
  const parsed = generateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: getT()("fd.gen.fill") };
  const r = await scall((c) => c.POST("/api/v1/fees/challans/preview", { body: parsed.data, signal: signal() }));
  return r.kind === "ok" ? { ok: true, preview: r.data } : { ok: false, error: feeMessage(r) };
}

export type GenerateResult = { ok: true; created: number; skipped: number; held: number; total_minor: number } | { ok: false; error: string };
export async function generateChallans(input: GenerateInput): Promise<GenerateResult> {
  await requireApiMode();
  const parsed = generateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: getT()("fd.gen.fill") };
  const r = await scall((c) => c.POST("/api/v1/fees/challans/generate", { body: parsed.data, signal: writeSignal() }));
  if (r.kind !== "ok") return { ok: false, error: writeMessage(r) };
  refresh();
  return { ok: true, created: r.data.created, skipped: r.data.skipped_existing, held: r.data.held_count, total_minor: r.data.total_minor };
}

const reasonSchema = z.string().trim().min(1).max(500);

export async function voidChallan(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = field(fd, "id");
  const reason = reasonSchema.safeParse(field(fd, "reason"));
  if (!UUID_RE.test(id)) return { error: generic() };
  if (!reason.success) return { error: getT()("fd.err.reason") };
  const r = await scall((c) => c.POST("/api/v1/fees/challans/{challan_id}/void", { params: { path: { challan_id: id } }, body: { reason: reason.data }, signal: signal() }));
  if (r.kind !== "ok") return { error: writeMessage(r), values: { reason: reason.data } };
  refresh();
  return { done: true };
}

// ---- payments ---------------------------------------------------------------------------------

const paymentSchema = z.object({
  student_id: uuid,
  amount_minor: z.int().positive().max(100_000_000_000),
  method: z.enum(["cash", "bank"]),
  reference: z.string().trim().max(100).nullable(),
  idempotency_key: z.uuid(),
});
/** `owner` is the school and user the attempt was made by; `resend` means it may already have been saved. */
export type PaymentInput = z.infer<typeof paymentSchema> & { owner: string; resend: boolean };

/**
 * `repeated`: the API already had this request (200), so no new money was recorded now.
 * `settled`: the API's answer closes the attempt; otherwise the browser must keep its key.
 */
export type CollectResult =
  | { ok: true; id: string; repeated: boolean }
  | { ok: false; settled: boolean; overBalance?: boolean; error: string };
export async function collectPayment({ owner, resend, ...input }: PaymentInput): Promise<CollectResult> {
  await requireApiMode();
  const t = getT();
  const parsed = paymentSchema.safeParse(input);
  if (!parsed.success) return { ok: false, settled: !resend, error: generic() };
  // The session may have changed since the page was drawn: never send one person's payment as another.
  const me = await scall((c) => c.GET("/api/v1/auth/me", { cache: "no-store", signal: signal() }));
  if (me.kind !== "ok") return { ok: false, settled: false, error: t("fd.err.unknownOutcome") };
  if ((await sessionOwner(me.data.id)) !== owner) {
    refresh();
    return { ok: false, settled: !resend, error: t("fd.err.otherUser") };
  }
  let status = 0;
  const r = await scall(async (c) => {
    const res = await c.POST("/api/v1/fees/payments", { body: parsed.data, signal: signal() });
    status = res.response.status;
    return res;
  });
  if (r.kind === "unavailable") return { ok: false, settled: false, error: t("fd.err.unknownOutcome") };
  refresh(); // the balance on screen may be out of date
  if (r.kind === "ok") return { ok: true, id: r.data.id, repeated: status === 200 };
  // 403 / 404 come before the API looks up the key: on a resend they say nothing about the earlier send.
  const settled = r.kind === "invalid" || !resend;
  const overBalance = r.kind === "invalid" && feeErrorKey(r.detail) === "fd.err.overBalance";
  return { ok: false, settled, overBalance, error: feeMessage(r) };
}

/** Draws the page again, so "Paid today" is current before an unanswered payment is decided on. */
export async function refreshPaidToday(): Promise<boolean> {
  await requireApiMode();
  // Also renews an expired session here, where a failure leaves the screen as it is.
  const me = await scall((c) => c.GET("/api/v1/auth/me", { cache: "no-store", signal: signal() }));
  if (me.kind !== "ok") return false;
  refresh();
  return true;
}

/** On success, opens the reversing entry's receipt. */
export async function reversePayment(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = field(fd, "id");
  const reason = reasonSchema.safeParse(field(fd, "reason"));
  if (!UUID_RE.test(id)) return { error: generic() };
  if (!reason.success) return { error: getT()("fd.err.reason") };
  const r = await scall((c) => c.POST("/api/v1/fees/payments/{payment_id}/reverse", { params: { path: { payment_id: id } }, body: { reason: reason.data }, signal: signal() }));
  if (r.kind !== "ok") {
    refresh();
    return { error: writeMessage(r), values: { reason: reason.data } };
  }
  refresh();
  redirect(`/admin/fees/receipts/${r.data.id}`);
}
