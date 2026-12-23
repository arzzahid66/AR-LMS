import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { studentsErrorKey } from "@/lib/students/errors";
import { classSchema, sectionSchema, staffSchema, studentSchema } from "@/lib/students/schemas";

const t = getT();
const base = {
  first_name: "Ayesha", last_name: "Khan", gender: "female", dob: "2015-04-02", admission_no: "", section_id: "", roll_no: "", family_id: "", family_address: "",
  g1_name: "Imran Khan", g1_relation: "father", g1_phone: "0300 1234567", g1_cnic: "", g2_name: "", g2_relation: "mother", g2_phone: "", g2_cnic: "",
} as const;

describe("studentSchema", () => {
  it("accepts a student with one guardian", () => expect(studentSchema(t).safeParse(base).success).toBe(true));
  it("needs a guardian unless a family is picked", () => {
    const bare = { ...base, g1_name: "" };
    expect(studentSchema(t).safeParse(bare).success).toBe(false);
    expect(studentSchema(t).safeParse({ ...bare, family_id: "x" }).success).toBe(true);
  });
  it("rejects bad phone, CNIC, date and roll number", () => {
    for (const bad of [{ g1_phone: "abc" }, { g1_cnic: "123" }, { dob: "2015-02-31" }, { roll_no: "0" }, { first_name: " " }]) {
      expect(studentSchema(t).safeParse({ ...base, ...bad }).success).toBe(false);
    }
  });
  it("accepts a CNIC with dashes", () => expect(studentSchema(t).safeParse({ ...base, g1_cnic: "35202-1234567-1" }).success).toBe(true));
});

describe("academics and staff schemas", () => {
  it("class needs a name and a branch", () => {
    expect(classSchema(t).safeParse({ name: "Grade 5", level_order: "5", branch_id: "b" }).success).toBe(true);
    expect(classSchema(t).safeParse({ name: "", level_order: "", branch_id: "b" }).success).toBe(false);
    expect(classSchema(t).safeParse({ name: "G", level_order: "101", branch_id: "b" }).success).toBe(false);
  });
  it("section capacity is optional but limited", () => {
    expect(sectionSchema(t).safeParse({ name: "A", capacity: "", class_id: "c" }).success).toBe(true);
    expect(sectionSchema(t).safeParse({ name: "A", capacity: "501", class_id: "c" }).success).toBe(false);
  });
  it("staff needs a name and a branch", () => {
    const ok = { name: "Nadia Iqbal", designation: "", phone: "", cnic: "", joined_on: "", employee_no: "", branch_id: "b", user_id: "" };
    expect(staffSchema(t).safeParse(ok).success).toBe(true);
    expect(staffSchema(t).safeParse({ ...ok, name: "" }).success).toBe(false);
  });
});

describe("studentsErrorKey", () => {
  it("maps known API refusals", () => {
    expect(studentsErrorKey("Section is full")).toBe("acd.err.full");
    expect(studentsErrorKey("something new")).toBeNull();
  });
});
