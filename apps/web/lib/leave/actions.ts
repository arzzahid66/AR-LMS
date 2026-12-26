"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";
import { askErrorKey, askSchema, decideError, noteSchema } from "@/lib/leave/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { UUID_RE, errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";

// Leave requests (API mode). The API checks the role, the flags, the child and the version.

async function guard() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

/** scall, keeping the status and detail of a refusal (429 is told apart from "no answer"). */
async function write<T>(run: Parameters<typeof scall<T>>[0]) {
  let status = 0;
  let detail = "";
  const result = await scall<T>(async (client) => {
    const res = await run(client);
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  return { ok: result.kind === "ok", status, detail };
}
// No answer or a server fault: the write may or may not have happened.
const lost = (status: number) => status === 0 || status >= 500;

export async function askLeave(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = getT();
  const student_id = field(form, "student_id");
  const values = { from_date: field(form, "from_date"), to_date: field(form, "to_date"), reason: field(form, "reason") };
  if (!UUID_RE.test(student_id)) return { error: t("sch.err.generic"), values };
  const parsed = askSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const r = await write((c) =>
    c.POST("/api/v1/parent/children/{student_id}/leave-requests", { params: { path: { student_id } }, body: parsed.data, signal: writeSignal() }),
  );
  revalidatePath("/parent/attendance/leave");
  if (r.ok) return { done: true };
  return { error: t(lost(r.status) ? "lv.err.lost" : askErrorKey(r.status, r.detail)), values };
}

export async function withdrawLeave(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = getT();
  const student_id = field(form, "student_id");
  const request_id = field(form, "request_id");
  if (!UUID_RE.test(student_id) || !UUID_RE.test(request_id)) return { error: t("sch.err.generic") };
  const r = await write((c) =>
    c.POST("/api/v1/parent/children/{student_id}/leave-requests/{request_id}/withdraw", {
      params: { path: { student_id, request_id } },
      signal: writeSignal(),
    }),
  );
  revalidatePath("/parent/attendance/leave");
  if (r.ok) return { done: true };
  if (lost(r.status)) return { error: t("lv.err.lost") };
  return { error: t(r.status === 409 ? "lv.err.tooLate" : askErrorKey(r.status, r.detail)) };
}

/** `values` says which request the answer is about; `stale` = reload before doing anything else with it. */
export async function decideLeave(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = getT();
  const request_id = field(form, "request_id");
  const decision = field(form, "decision");
  const version = Number(field(form, "version"));
  const values = { request_id, name: field(form, "name") };
  if (!UUID_RE.test(request_id) || !Number.isInteger(version) || (decision !== "approved" && decision !== "rejected")) {
    return { error: t("sch.err.generic"), values };
  }
  let note: string | null = null;
  if (decision === "rejected") {
    const parsed = noteSchema(t).safeParse(field(form, "note"));
    if (!parsed.success) return { fields: { note: parsed.error.issues[0].message }, values };
    note = parsed.data;
  }
  const r = await write((c) =>
    c.PUT("/api/v1/attendance/leave-requests/{request_id}/decision", {
      params: { path: { request_id } },
      body: { decision, note, version },
      signal: writeSignal(),
    }),
  );
  if (lost(r.status) && !r.ok) return { error: t("lv.err.lostDecision"), stale: true, values };
  if (!r.ok) {
    // No refresh here: the message stays next to the request until the user reloads.
    const problem = decideError(r.status, r.detail);
    return { error: t(problem.key), stale: problem.reload, values };
  }
  revalidatePath("/teacher", "layout");
  revalidatePath("/admin/attendance", "layout");
  return { done: true, values: { ...values, decision } };
}
