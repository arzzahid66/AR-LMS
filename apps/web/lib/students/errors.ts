// Friendly text for the students module's plain-English refusals (409 / 422). Unknown messages fall back
// to the school settings list, then to the API's own wording.
import type { MessageKey } from "@/messages/en";

const KNOWN: Record<string, MessageKey> = {
  "class is in use": "acd.err.inUse",
  "class still has sections": "acd.err.inUse",
  "section is in use": "acd.err.inUse",
  "subject is in use": "acd.err.inUse",
  "a class with this name already exists in this branch": "acd.err.exists",
  "a section with this name already exists in this class": "acd.err.exists",
  "a subject with this name already exists": "acd.err.exists",
  "a subject with this code already exists": "acd.err.exists",
  "admission number already exists": "acd.err.admissionNo",
  "employee number already exists": "acd.err.staffNo",
  "roll number is already taken in this section": "acd.err.full",
  "section is full": "acd.err.full",
  "no current academic session is set": "acd.err.noSession",
  "only active students can be enrolled": "acd.err.inactive",
  "class teacher must be active staff of the class's branch": "acd.err.teacher",
  "this login is already linked to another staff member": "acd.err.exists",
};

export function studentsErrorKey(detail: string): MessageKey | null {
  return KNOWN[detail.trim().toLowerCase()] ?? null;
}
