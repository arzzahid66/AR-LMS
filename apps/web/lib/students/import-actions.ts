"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { getT } from "@/lib/i18n";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { UUID_RE } from "@/lib/school/api";
import { CALL_MS, RUN_MS, compactReport, refusal, toDecisions, type Busy, type Pending, type Refusal, type Report } from "@/lib/students/import";
import { queued } from "@/lib/students/import-route";
import { isApiMode } from "@/lib/tenant";

// Server actions of the student import (API mode only). The API checks the module, `students.manage`
// and the branch, and re-checks every row inside the import's own transaction.

async function requireApiMode() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

export type ImportResult =
  | { kind: "ok"; report: Report }
  /** The API said no; `report` is how things stand now. */
  | { kind: "refused"; reason: Refusal; report: Report | null }
  /** Turned away by the API's queue before any work: try again. */
  | { kind: "busy"; why: Busy }
  | { kind: "lost" }
  | { kind: "gone" };

async function fetchReport(id: string): Promise<ImportResult> {
  const r = await queued((c) => c.GET("/api/v1/students/imports/{import_id}", { params: { path: { import_id: id } }, cache: "no-store", signal: AbortSignal.timeout(CALL_MS) }));
  if (r.kind === "ok") return { kind: "ok", report: compactReport(r.data) };
  if (r.kind === "busy") return r;
  return r.kind === "unavailable" ? { kind: "lost" } : { kind: "gone" };
}

async function refused(id: string, detail: string): Promise<ImportResult> {
  const now = await fetchReport(id);
  if (now.kind === "gone") return now;
  return { kind: "refused", reason: refusal(detail), report: now.kind === "ok" ? now.report : null };
}

export async function reloadImport(id: string): Promise<ImportResult> {
  await requireApiMode();
  return UUID_RE.test(id) ? fetchReport(id) : { kind: "gone" };
}

export async function saveImportDecisions(id: string, pending: Pending): Promise<ImportResult> {
  await requireApiMode();
  if (!UUID_RE.test(id)) return { kind: "gone" };
  const r = await queued((c) =>
    c.PUT("/api/v1/students/imports/{import_id}/decisions", {
      params: { path: { import_id: id } },
      body: { decisions: toDecisions(pending) },
      signal: AbortSignal.timeout(CALL_MS),
    }),
  );
  if (r.kind === "ok") return { kind: "ok", report: compactReport(r.data) };
  if (r.kind === "busy") return r;
  if (r.kind === "invalid") return refused(id, r.detail);
  return r.kind === "unavailable" ? { kind: "lost" } : { kind: "gone" };
}

export async function runImport(id: string, token: string): Promise<ImportResult> {
  await requireApiMode();
  if (!UUID_RE.test(id)) return { kind: "gone" };
  const r = await queued((c) =>
    c.POST("/api/v1/students/imports/{import_id}/run", { params: { path: { import_id: id } }, body: { token }, signal: AbortSignal.timeout(RUN_MS) }),
  );
  if (r.kind === "ok") {
    revalidatePath("/admin", "layout");
    return { kind: "ok", report: compactReport(r.data) };
  }
  if (r.kind === "busy") return r;
  if (r.kind === "invalid") return refused(id, r.detail);
  return r.kind === "unavailable" ? { kind: "lost" } : { kind: "gone" };
}

/** Throw away an open upload (the uploaded rows are cleared). */
export async function discardImport(_prev: AuthFormState, fd: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const id = String(fd.get("import_id") ?? "");
  if (!UUID_RE.test(id)) return { error: t("sch.err.generic") };
  const r = await queued((c) => c.DELETE("/api/v1/students/imports/{import_id}", { params: { path: { import_id: id } }, signal: AbortSignal.timeout(CALL_MS) }));
  if (r.kind === "busy") return { error: t(`imp.busy.${r.why}`) };
  if (r.kind === "unavailable") return { error: t("sch.err.unavailable") };
  if (r.kind === "invalid") return { error: t("imp.err.discardImported") };
  if (r.kind === "forbidden") return { error: t("sch.err.forbidden") };
  revalidatePath("/admin/students/import", "layout");
  redirect("/admin/students/import");
}
