// What each mock login may see of its school's data, cut on the server before anything goes to the
// browser (planned: the API scopes every query the same way; parents only via student_guardians).
// Allow-lists: each view names the fields it sends. Fields it does not need are left out entirely
// (the client store fills them with empty values); a new required SchoolData field fails typecheck
// here until someone decides who may see it (never "everything minus a few").
import { challanStudentId } from "@/lib/fees";
import type { SchoolData, SchoolView } from "@/mocks/school-types";

/** Classes and sections for these section ids only (for "Class 1 A" labels). */
function sectionsOnly(data: SchoolData, sectionIds: Set<string>) {
  const sections = data.sections.filter((s) => sectionIds.has(s.id));
  const classIds = new Set(sections.map((s) => s.class_id));
  return { sections, classes: data.classes.filter((c) => classIds.has(c.id)) };
}

/** Teacher: students of the assigned sections and their attendance. No fees, families, guardians or school-wide counts. */
export function teacherView(data: SchoolData): SchoolView {
  const sectionIds = new Set(data.session.teacher_section_ids);
  const students = data.students.filter((s) => sectionIds.has(s.section_id));
  const studentIds = new Set(students.map((s) => s.id));
  return {
    today: data.today,
    ...sectionsOnly(data, sectionIds),
    students,
    attendance: data.attendance.filter((r) => studentIds.has(r.student_id)),
    notifications: data.notifications.filter((n) => studentIds.has(n.student_id)),
    session: { teacher_name: data.session.teacher_name, teacher_section_ids: data.session.teacher_section_ids, parent_family_id: "" },
  };
}

/** Parent: only the children of the signed-in parent's family, their attendance and fee records, plus school announcements. */
export function parentView(data: SchoolData): SchoolView {
  const familyId = data.session.parent_family_id;
  const students = data.students.filter((s) => s.family_id === familyId && s.status === "active");
  const studentIds = new Set(students.map((s) => s.id));
  const challanIds = new Set(data.challans.filter((c) => studentIds.has(challanStudentId(data, c.id) ?? "")).map((c) => c.id));
  const allocations = data.allocations.filter((a) => challanIds.has(a.challan_id));
  const paymentIds = new Set(allocations.map((a) => a.payment_id));
  return {
    today: data.today,
    ...sectionsOnly(data, new Set(students.map((s) => s.section_id))),
    students,
    families: data.families.filter((f) => f.id === familyId),
    guardians: data.guardians.filter((g) => g.family_id === familyId),
    challans: data.challans.filter((c) => challanIds.has(c.id)),
    items: data.items.filter((i) => challanIds.has(i.challan_id)),
    allocations,
    payments: data.payments.filter((p) => paymentIds.has(p.id)),
    attendance: data.attendance.filter((r) => studentIds.has(r.student_id)),
    notifications: data.notifications.filter((n) => studentIds.has(n.student_id)),
    announcements: data.announcements,
    session: { teacher_name: "", teacher_section_ids: [], parent_family_id: familyId },
  };
}
