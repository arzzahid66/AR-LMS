"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { UUID_RE, scall, type SResult } from "@/lib/school/api";
import { schoolErrorKey } from "@/lib/school/errors";
import { roleKeyFromName, submittedPermissions } from "@/lib/school/permissions";
import { branchSchema, renameRoleSchema, roleSchema, sessionSchema, userSchema } from "@/lib/school/schemas";
import { generateTempPassword } from "@/lib/school/temp-password";
import { isApiMode } from "@/lib/tenant";
import { writeProblemKey, writeSignal } from "@/lib/school/write";

// School admin server actions (API mode only). Every input is validated again here with the same zod
// rules as the form; the API checks permissions, branch scope and the escalation / last-admin rules and
// its refusals come back as friendly messages. Tokens never reach the browser.

const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};
const asId = (v: string) => (UUID_RE.test(v) ? v : null);
const ROOT = "/admin/settings";

// Server actions are POSTable on any host with a Next-Action header: refuse the platform host,
// forwarded actions and mock mode, like the sign-in actions do.
async function requireApiMode() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

/** The API's refusal as a sentence a person can read. */
function message(r: Exclude<SResult<unknown>, { kind: "ok" }>): string {
  const t = getT();
  if (r.kind === "unavailable") return t(writeProblemKey(r));
  if (r.kind === "not_found") return t("sch.err.notFound");
  const key = schoolErrorKey(r.detail);
  if (key) return t(key);
  if (r.kind === "forbidden") return t("sch.err.forbidden");
  return r.detail ? t("sch.err.rejected", { detail: r.detail }) : t("sch.err.generic");
}

function failure(r: Exclude<SResult<unknown>, { kind: "ok" }>, values?: Record<string, string>): AuthFormState {
  return { error: message(r), values };
}

const done = (): AuthFormState => {
  revalidatePath(ROOT, "layout");
  return { done: true };
};

// ---- users ------------------------------------------------------------------------------------

export async function createUser(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const raw = Object.fromEntries(["username", "email", "phone", "role_id", "branch_id"].map((n) => [n, field(formData, n)]));
  const parsed = userSchema(t).safeParse(raw);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const { username, email, phone } = parsed.data;
  const roleId = asId(raw.role_id);
  const branchId = asId(raw.branch_id);
  const temporary_password = generateTempPassword(username);
  const created = await scall((c) =>
    c.POST("/api/v1/users", { body: { username, temporary_password, email: email || null, phone: phone || null }, signal: writeSignal() }),
  );
  if (created.kind !== "ok") return failure(created, raw);

  let roleError = "";
  if (roleId) {
    const assigned = await scall((c) =>
      c.POST("/api/v1/users/{user_id}/roles", {
        params: { path: { user_id: created.data.id } },
        body: { role_id: roleId, branch_id: branchId },
        signal: writeSignal(),
      }),
    );
    if (assigned.kind !== "ok") roleError = message(assigned);
  }
  revalidatePath(ROOT, "layout");
  // The temporary password is shown once, then gone: we do not store it.
  return { done: true, data: { id: created.data.id, username, temporary_password, roleError } };
}

export async function setUserStatus(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(formData, "user_id"));
  const enable = field(formData, "enable") === "1";
  if (!id) return { error: getT()("sch.err.generic") };
  const r = await scall((c) =>
    enable
      ? c.POST("/api/v1/users/{user_id}/enable", { params: { path: { user_id: id } }, signal: writeSignal() })
      : c.POST("/api/v1/users/{user_id}/disable", { params: { path: { user_id: id } }, signal: writeSignal() }),
  );
  return r.kind === "ok" ? done() : failure(r);
}

export async function assignRole(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const userId = asId(field(formData, "user_id"));
  const roleId = asId(field(formData, "role_id"));
  const branchRaw = field(formData, "branch_id");
  const branchId = asId(branchRaw);
  if (!userId || !roleId || (branchRaw !== "" && !branchId)) return { error: getT()("sch.err.generic") };
  const r = await scall((c) =>
    c.POST("/api/v1/users/{user_id}/roles", {
      params: { path: { user_id: userId } },
      body: { role_id: roleId, branch_id: branchId },
      signal: writeSignal(),
    }),
  );
  return r.kind === "ok" ? done() : failure(r);
}

export async function removeRole(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const userId = asId(field(formData, "user_id"));
  const assignmentId = asId(field(formData, "assignment_id"));
  if (!userId || !assignmentId) return { error: getT()("sch.err.generic") };
  const r = await scall((c) =>
    c.DELETE("/api/v1/users/{user_id}/roles/{assignment_id}", {
      params: { path: { user_id: userId, assignment_id: assignmentId } },
      signal: writeSignal(),
    }),
  );
  return r.kind === "ok" ? done() : failure(r);
}

// ---- roles ------------------------------------------------------------------------------------

export async function createRole(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const raw = { name: field(formData, "name") };
  const parsed = roleSchema(t).safeParse(raw);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const key = roleKeyFromName(parsed.data.name);
  if (!key) return { fields: { name: t("sch.err.roleName") }, values: raw };
  const r = await scall((c) => c.POST("/api/v1/roles", { body: { key, name: parsed.data.name, permissions: [] }, signal: writeSignal() }));
  if (r.kind !== "ok") return failure(r, raw);
  revalidatePath(ROOT, "layout");
  redirect(`${ROOT}/roles/${r.data.id}`); // pick its permissions next
}

export async function renameRole(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const id = asId(field(formData, "role_id"));
  const raw = { name: field(formData, "name") };
  const parsed = renameRoleSchema(t).safeParse(raw);
  if (!id) return { error: t("sch.err.generic") };
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const r = await scall((c) => c.PATCH("/api/v1/roles/{role_id}", { params: { path: { role_id: id } }, body: { name: parsed.data.name }, signal: writeSignal() }));
  return r.kind === "ok" ? done() : failure(r, raw);
}

export async function setRolePermissions(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(formData, "role_id"));
  if (!id) return { error: getT()("sch.err.generic") };
  const permissions = submittedPermissions(formData.getAll("perm"));
  const r = await scall((c) =>
    c.PUT("/api/v1/roles/{role_id}/permissions", { params: { path: { role_id: id } }, body: { permissions }, signal: writeSignal() }),
  );
  return r.kind === "ok" ? done() : failure(r);
}

export async function deleteRole(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(formData, "role_id"));
  if (!id) return { error: getT()("sch.err.generic") };
  const r = await scall((c) => c.DELETE("/api/v1/roles/{role_id}", { params: { path: { role_id: id } }, signal: writeSignal() }));
  if (r.kind !== "ok") return failure(r);
  revalidatePath(ROOT, "layout");
  redirect(`${ROOT}/roles`);
}

// ---- branches ---------------------------------------------------------------------------------

export async function createBranch(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const raw = { name: field(formData, "name"), address: field(formData, "address") };
  const parsed = branchSchema(getT()).safeParse(raw);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const { name, address } = parsed.data;
  const r = await scall((c) => c.POST("/api/v1/branches", { body: { name, address: address || null }, signal: writeSignal() }));
  return r.kind === "ok" ? done() : failure(r, raw);
}

export async function updateBranch(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const id = asId(field(formData, "branch_id"));
  const raw = { name: field(formData, "name"), address: field(formData, "address") };
  const parsed = branchSchema(t).safeParse(raw);
  if (!id) return { error: t("sch.err.generic") };
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const { name, address } = parsed.data;
  // An empty string clears the address (null would mean "leave as is").
  const r = await scall((c) => c.PATCH("/api/v1/branches/{branch_id}", { params: { path: { branch_id: id } }, body: { name, address }, signal: writeSignal() }));
  return r.kind === "ok" ? done() : failure(r, raw);
}

export async function setBranchActive(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(formData, "branch_id"));
  if (!id) return { error: getT()("sch.err.generic") };
  const is_active = field(formData, "active") === "1";
  const r = await scall((c) => c.PATCH("/api/v1/branches/{branch_id}", { params: { path: { branch_id: id } }, body: { is_active }, signal: writeSignal() }));
  return r.kind === "ok" ? done() : failure(r);
}

// ---- academic sessions ------------------------------------------------------------------------

export async function createSession(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const raw = { name: field(formData, "name"), starts_on: field(formData, "starts_on"), ends_on: field(formData, "ends_on") };
  const parsed = sessionSchema(getT()).safeParse(raw);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const r = await scall((c) =>
    c.POST("/api/v1/academic-sessions", {
      body: { name: parsed.data.name, starts_on: parsed.data.starts_on, ends_on: parsed.data.ends_on, is_current: formData.get("is_current") === "on" },
      signal: writeSignal(),
    }),
  );
  return r.kind === "ok" ? done() : failure(r, raw);
}

export async function updateSession(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const t = getT();
  const id = asId(field(formData, "session_id"));
  const raw = { name: field(formData, "name"), starts_on: field(formData, "starts_on"), ends_on: field(formData, "ends_on") };
  const parsed = sessionSchema(t).safeParse(raw);
  if (!id) return { error: t("sch.err.generic") };
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: raw };
  const { name, starts_on, ends_on } = parsed.data;
  const r = await scall((c) =>
    c.PATCH("/api/v1/academic-sessions/{session_id}", { params: { path: { session_id: id } }, body: { name, starts_on, ends_on }, signal: writeSignal() }),
  );
  return r.kind === "ok" ? done() : failure(r, raw);
}

export async function setCurrentSession(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  await requireApiMode();
  const id = asId(field(formData, "session_id"));
  if (!id) return { error: getT()("sch.err.generic") };
  const r = await scall((c) => c.POST("/api/v1/academic-sessions/{session_id}/set-current", { params: { path: { session_id: id } }, signal: writeSignal() }));
  return r.kind === "ok" ? done() : failure(r);
}
