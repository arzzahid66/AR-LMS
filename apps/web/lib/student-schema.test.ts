import { describe, expect, it } from "vitest";
import { getT } from "./i18n";
import { newFamilyStep, studentStep } from "./student-schema";

const t = getT();
const student = { first_name: "Sara", last_name: "Malik", dob: "2016-05-04", gender: "female" };
const guardian = { guardian_first_name: "Kashif", guardian_last_name: "Malik", relation: "father", phone: "0300-7654321", address: "" };

describe("Form-B / CNIC (dashes optional, saved with dashes)", () => {
  it("accepts 13 digits without dashes and saves 35202-1234567-1", () => {
    expect(studentStep(t, "2026-12-22").parse({ ...student, form_b_no: "3520212345671" }).form_b_no).toBe("35202-1234567-1");
    expect(newFamilyStep(t).parse({ ...guardian, cnic: "3520212345671" }).cnic).toBe("35202-1234567-1");
  });

  it("accepts the dashed form unchanged and empty as empty", () => {
    expect(studentStep(t, "2026-12-22").parse({ ...student, form_b_no: "35202-1234567-1" }).form_b_no).toBe("35202-1234567-1");
    expect(newFamilyStep(t).parse({ ...guardian, cnic: " 35202-1234567-1 " }).cnic).toBe("35202-1234567-1");
    expect(newFamilyStep(t).parse({ ...guardian, cnic: "" }).cnic).toBe("");
  });

  it("rejects wrong lengths and letters", () => {
    for (const bad of ["352021234567", "35202123456712", "35202-1234567-12", "3520A12345671"]) {
      expect(newFamilyStep(t).safeParse({ ...guardian, cnic: bad }).success).toBe(false);
    }
  });
});
