// Small read helpers over one school's data (all lookups stay inside that school's data).
import type { Guardian, SchoolData, Student } from "@/mocks/school-types";

export const fullName = (p: { first_name: string; last_name: string }) => `${p.first_name} ${p.last_name}`.trim();

export function sectionLabel(data: SchoolData, sectionId: string): string {
  const section = data.sections.find((s) => s.id === sectionId);
  const cls = data.classes.find((c) => c.id === section?.class_id);
  return section && cls ? `${cls.name} ${section.name}` : "";
}

export function classIdOf(data: SchoolData, student: Student): string | undefined {
  return data.sections.find((s) => s.id === student.section_id)?.class_id;
}

export function guardiansOf(data: SchoolData, familyId: string): Guardian[] {
  return data.guardians.filter((g) => g.family_id === familyId);
}

/** Digits only, so "0300-1234567" and "03001234567" match. */
export const digits = (text: string) => text.replace(/\D/g, "");

/** Search by name, admission no. or guardian phone, within this school only. */
export function matchesStudent(data: SchoolData, student: Student, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (fullName(student).toLowerCase().includes(q) || student.admission_no.toLowerCase().includes(q)) return true;
  const qd = digits(q);
  return qd.length >= 4 && guardiansOf(data, student.family_id).some((g) => digits(g.phone).includes(qd));
}

/** Next challan no. for a month in this school: CH-<yymm>-<0001>. */
export function nextChallanNo(data: SchoolData, period: string, offset = 0): string {
  const prefix = `CH-${period.slice(2, 4)}${period.slice(5)}-`;
  const used = data.challans.filter((c) => c.challan_no.startsWith(prefix)).map((c) => Number(c.challan_no.slice(prefix.length)) || 0);
  return `${prefix}${String(Math.max(0, ...used) + 1 + offset).padStart(4, "0")}`;
}

export function nextReceiptNo(data: SchoolData): string {
  const used = data.payments.map((p) => Number(p.receipt_no.replace(/\D/g, "")) || 0);
  return `R-${String(Math.max(0, ...used) + 1).padStart(5, "0")}`;
}

/** Prototype clock: the fixed mock "today" with the current Pakistan time. */
export function nowOn(today: string): string {
  const time = new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Karachi", hour12: false });
  return `${today}T${time}+05:00`;
}
