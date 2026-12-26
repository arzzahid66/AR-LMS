"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import type { ApiClient, components } from "@fss/api-client";
import { getT } from "@/lib/i18n";
import { USERNAME_RE } from "@/lib/parent/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { UUID_RE, scall, signal, type SResult } from "@/lib/school/api";
import { writeProblemKey, writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";

// Parent logins (API mode only). The API checks the flag, `students.manage` and the family's branch.
// The temporary password is only ever part of an action's answer: never logged, stored or revalidated.

export type GuardianLogin = components["schemas"]["GuardianLogin"];

export type LoginResult =
  | { kind: "issued"; login: GuardianLogin; password: string; validUntil: string }
  | { kind: "ok"; login: GuardianLogin }
  | { kind: "taken"; suggested: string }
  /** `login` is how things stand now, when we could ask. */
  | { kind: "error"; error: string; login?: GuardianLogin };

async function requireApiMode() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

const stateOf = (guardian_id: string) =>
  scall((c) => c.GET("/api/v1/students/guardians/{guardian_id}/login", { params: { path: { guardian_id } }, cache: "no-store", signal: signal() }));

type Call<T> = (c: ApiClient) => Promise<{ data?: T; error?: unknown; response: Response }>;

/** One write. A refusal comes back as a sentence, with the state read again. */
async function write<T>(guardianId: string, run: Call<T>, done: (data: T) => LoginResult | Promise<LoginResult>): Promise<LoginResult> {
  const t = getT();
  let status = 0;
  let body: unknown;
  let retryAfter = false; // the API sends it when it was too busy to start
  const r: SResult<T> = await scall(async (c) => {
    const res = await run(c);
    status = res.response.status;
    body = res.error;
    retryAfter = res.response.headers.has("retry-after");
    return res;
  });
  if (r.kind === "ok") return done(r.data);
  const suggested = (body as { suggested_username?: unknown } | undefined)?.suggested_username;
  if (status === 409 && typeof suggested === "string") return { kind: "taken", suggested };
  let error = t("sch.err.generic");
  if (status === 429) error = t("pl.err.tooMany");
  else if (status === 503 && retryAfter && !(r.kind === "unavailable" && r.importing)) error = t("pl.err.busy");
  else if (r.kind === "unavailable") error = t(writeProblemKey(r, "pl.err.noAnswer"));
  else if (r.kind === "forbidden") error = r.detail.startsWith("this account has other roles") ? t("pl.otherRoles") : r.detail.includes("head office") ? t("pl.headOffice") : t("sch.err.forbidden");
  else if (r.kind === "not_found") error = t("sch.err.notFound");
  else if (r.detail.startsWith("this guardian already has a login")) error = t("pl.err.exists");
  else if (r.detail.startsWith("this guardian has no login")) error = t("pl.err.none");
  else if (r.detail.startsWith("the parent role")) error = t("pl.err.role");
  const now = await stateOf(guardianId);
  return { kind: "error", error, login: now.kind === "ok" ? now.data : undefined };
}

const bad = (): LoginResult => ({ kind: "error", error: getT()("sch.err.generic") });

export async function createParentLogin(guardianId: string, username: string): Promise<LoginResult> {
  await requireApiMode();
  if (!UUID_RE.test(guardianId) || !USERNAME_RE.test(username)) return bad();
  return write(
    guardianId,
    (c) => c.POST("/api/v1/students/guardians/{guardian_id}/login", { params: { path: { guardian_id: guardianId } }, body: { username }, signal: writeSignal() }),
    (data) => ({ kind: "issued", login: data.login, password: data.temporary_password, validUntil: data.valid_until }),
  );
}

export async function resetParentPassword(guardianId: string): Promise<LoginResult> {
  await requireApiMode();
  if (!UUID_RE.test(guardianId)) return bad();
  return write(
    guardianId,
    (c) => c.POST("/api/v1/students/guardians/{guardian_id}/login/reset-password", { params: { path: { guardian_id: guardianId } }, signal: writeSignal() }),
    (data) => ({ kind: "issued", login: data.login, password: data.temporary_password, validUntil: data.valid_until }),
  );
}

export async function setParentLoginEnabled(guardianId: string, enable: boolean): Promise<LoginResult> {
  await requireApiMode();
  if (!UUID_RE.test(guardianId)) return bad();
  const init = { params: { path: { guardian_id: guardianId } }, signal: writeSignal() };
  return write(
    guardianId,
    (c) => (enable ? c.POST("/api/v1/students/guardians/{guardian_id}/login/enable", init) : c.POST("/api/v1/students/guardians/{guardian_id}/login/disable", init)),
    (login) => ({ kind: "ok", login }),
  );
}

export async function linkSibling(guardianId: string, studentId: string): Promise<LoginResult> {
  await requireApiMode();
  if (!UUID_RE.test(guardianId) || !UUID_RE.test(studentId)) return bad();
  return write(
    guardianId,
    (c) => c.POST("/api/v1/students/{student_id}/guardians/{guardian_id}", { params: { path: { student_id: studentId, guardian_id: guardianId } }, signal: writeSignal() }),
    async () => {
      const now = await stateOf(guardianId);
      return now.kind === "ok" ? { kind: "ok", login: now.data } : { kind: "error", error: getT()("pl.err.noAnswer") };
    },
  );
}

/** Read the state again, after an answer that never arrived. */
export async function reloadParentLogin(guardianId: string): Promise<LoginResult> {
  await requireApiMode();
  if (!UUID_RE.test(guardianId)) return bad();
  try {
    const now = await stateOf(guardianId);
    return now.kind === "ok" ? { kind: "ok", login: now.data } : { kind: "error", error: getT()("sch.err.unavailable") };
  } catch (error) {
    unstable_rethrow(error);
    return { kind: "error", error: getT()("sch.err.unavailable") };
  }
}
