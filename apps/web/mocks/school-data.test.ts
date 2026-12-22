import { describe, expect, it } from "vitest";
import { challanBalance, challanStatus } from "@/lib/fees";
import { getT } from "@/lib/i18n";
import { fullName } from "@/lib/school";
import { classStep } from "@/lib/student-schema";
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
