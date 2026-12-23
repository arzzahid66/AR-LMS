// Friendly text for the API's plain-English refusals (403 / 409 / 422 / 400). Unknown messages are
// shown as the API wrote them (they are written for people, never contain secrets).
import type { MessageKey } from "@/messages/en";

const KNOWN: Record<string, MessageKey> = {
  "cannot grant permissions you do not have": "sch.err.escalation",
  "cannot grant access you do not have": "sch.err.escalation",
  "cannot revoke access you do not have": "sch.err.escalation",
  "cannot change a user with more access than you": "sch.err.escalation",
  "you cannot change your own access": "sch.err.self",
  "cannot disable the last active admin": "sch.err.lastAdmin",
  "cannot remove the last admin": "sch.err.lastAdmin",
  "system roles cannot be renamed": "sch.err.systemRole",
  "system roles cannot be deleted": "sch.err.systemRole",
  "the admin role always has every permission": "sch.err.systemRole",
  "role is assigned to users": "sch.err.roleInUse",
  "a role with this key already exists": "sch.err.roleExists",
  "username already taken": "sch.err.usernameTaken",
  "user already has this role here": "sch.err.hasRole",
  "a session with this name already exists": "sch.err.sessionExists",
  "ends_on must be after starts_on": "sch.err.dateOrder",
  "the main branch cannot be deactivated": "sch.err.mainBranch",
  "only an all-branches manager can (de)activate a branch": "sch.err.branchWide",
};

export function schoolErrorKey(detail: string): MessageKey | null {
  return KNOWN[detail.trim().toLowerCase()] ?? null;
}
