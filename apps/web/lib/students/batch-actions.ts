"use server";

import { redirect } from "next/navigation";
import type { components } from "@fss/api-client";
import { getT } from "@/lib/i18n";
import { BATCH_SIZE, type BatchAnswer, type BatchGuardian } from "@/lib/parent/batch";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";

// Parent logins for a whole section (API mode only). The temporary passwords are only ever part of the
// answer: never logged, stored or revalidated. A lost session is reported, not redirected, so the slips
// already on screen stay there.

export type ParentLoginList = components["schemas"]["ParentLoginList"];

async function requireApiMode() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

export async function loadParentLogins(sectionId: string): Promise<{ kind: "ok"; list: ParentLoginList } | { kind: "error"; error: string }> {
  await requireApiMode();
  const t = getT();
  if (!UUID_RE.test(sectionId)) return { kind: "error", error: t("sch.err.generic") };
  try {
    const r = await scall((c) => c.GET("/api/v1/students/parent-logins", { params: { query: { section_id: sectionId } }, cache: "no-store", signal: signal() }));
    return r.kind === "ok" ? { kind: "ok", list: r.data } : { kind: "error", error: t(r.kind === "forbidden" ? "sch.err.forbidden" : "sch.err.unavailable") };
  } catch {
    return { kind: "error", error: t("plb.err.signedOut") };
  }
}

export async function makeParentLogins(sectionId: string, guardians: BatchGuardian[]): Promise<BatchAnswer> {
  await requireApiMode();
  const t = getT();
  if (!UUID_RE.test(sectionId) || guardians.length < 1 || guardians.length > BATCH_SIZE || !guardians.every((g) => UUID_RE.test(g.guardian_id))) {
    return { kind: "stop", error: t("sch.err.generic") };
  }
  let status = 0;
  let retryAfter: string | null = null;
  try {
    const r = await scall(async (c) => {
      const res = await c.POST("/api/v1/students/parent-logins", { body: { section_id: sectionId, guardians }, signal: writeSignal() });
      status = res.response.status;
      retryAfter = res.response.headers.get("retry-after");
      return res;
    });
    if (r.kind === "ok") return { kind: "ok", results: r.data };
    if ((status === 429 || status === 503) && retryAfter !== null) return { kind: "wait", seconds: Number(retryAfter) || 5 };
    if (status === 429) return { kind: "stop", error: t("plb.err.hour") };
    if (r.kind === "unavailable") return { kind: "lost" };
    if (r.kind === "not_found") return { kind: "stop", error: t("sch.err.notFound") };
    if (r.detail.startsWith("the parent role")) return { kind: "stop", error: t("pl.err.role") };
    return { kind: "stop", error: t(r.kind === "forbidden" ? "sch.err.forbidden" : "sch.err.generic") };
  } catch {
    return { kind: "stop", error: t("plb.err.signedOut") }; // the session ended before anything was sent
  }
}
