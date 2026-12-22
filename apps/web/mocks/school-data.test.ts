import { describe, expect, it } from "vitest";
import { challanBalance, challanStatus } from "@/lib/fees";
import { getT } from "@/lib/i18n";
import { fullName } from "@/lib/school";
import { classStep } from "@/lib/student-schema";
import { parentView, teacherView } from "@/lib/views";
import { getSchoolData } from "./school-data";

const alNoor = getSchoolData("al-noor");
const city = getSchoolData("city-grammar");

describe("school mock data", () => {
  it("each school has its own records; a name may repeat across schools", () => {
    const ids = new Set(alNoor.students.map((s) => s.id));
    expect(city.students.some((s) => ids.has(s.id))).toBe(false);
    expect(alNoor.students.map(fullName)).toContain("Ayesha Khan");
    expect(city.students.map(fullName)).toContain("Ayesha Khan");
  });

  it("admission numbers are unique within a school", () => {
    for (const d of [alNoor, city]) {
      const nos = d.students.map((s) => s.admission_no);
      expect(new Set(nos).size).toBe(nos.length);
    }
  });

  it("has challans in every state and no overpaid challan", () => {
    const states = new Set(alNoor.challans.map((c) => challanStatus(alNoor, c, alNoor.today)));
    expect([...states].sort()).toEqual(["issued", "overdue", "paid", "partial"]);
    for (const c of alNoor.challans) expect(challanBalance(alNoor, c.id)).toBeGreaterThanOrEqual(0);
    expect(alNoor.items.some((i) => i.carried_from_challan_id)).toBe(true);
  });

  it("rejects a duplicate admission no. only within the same school", () => {
    const taken = new Set(alNoor.students.map((s) => s.admission_no.toLowerCase()));
    const schema = classStep(getT(), taken);
    expect(schema.safeParse({ section_id: "x", admission_no: "1001" }).success).toBe(false);
    expect(schema.safeParse({ section_id: "x", admission_no: "9999" }).success).toBe(true);
  });
});

describe("what each login gets", () => {
  it("parent view holds only the parent's own children and their records", () => {
    const v = parentView(alNoor);
    expect(v.students.map(fullName).sort()).toEqual(["Ayesha Khan", "Hafsa Khan"]);
    const ids = new Set(v.students.map((s) => s.id));
    expect(v.attendance.every((r) => ids.has(r.student_id))).toBe(true);
    expect(v.challans?.length ?? 0).toBeGreaterThan(0);
    expect((v.families ?? []).map((f) => f.id)).toEqual([alNoor.session.parent_family_id]);
    expect((v.guardians ?? []).every((g) => g.family_id === alNoor.session.parent_family_id)).toBe(true);
    expect(v).not.toHaveProperty("fee_heads");
    expect(v).not.toHaveProperty("fee_structures");
    expect(v).not.toHaveProperty("attendance_today");
    expect(v.session.teacher_name).toBe("");
    const classIds = new Set(v.sections.map((s) => s.class_id));
    expect(v.sections.every((s) => v.students.some((st) => st.section_id === s.id))).toBe(true);
    expect(v.classes.every((c) => classIds.has(c.id))).toBe(true);
  });

  it("teacher view holds only the assigned sections and no fee data", () => {
    const v = teacherView(alNoor);
    const sections = new Set(alNoor.session.teacher_section_ids);
    expect(v.students.length).toBeGreaterThan(0);
    expect(v.students.every((s) => sections.has(s.section_id))).toBe(true);
    // Not sent at all (not even as empty lists).
    for (const key of ["fee_heads", "fee_structures", "challans", "items", "payments", "allocations", "families", "guardians", "announcements", "attendance_today"]) {
      expect(v).not.toHaveProperty(key);
    }
    expect(v.session.parent_family_id).toBe("");
    expect(v.sections.map((s) => s.id).sort()).toEqual([...sections].sort());
  });
});
