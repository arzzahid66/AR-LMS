import { describe, expect, it } from "vitest";
import { planWarning } from "@/lib/students/plan";

describe("students cap notice", () => {
  it("says nothing without a limit, below it, or when the usage could not be read", () => {
    expect(planWarning(null)).toBeNull();
    expect(planWarning({ cap: null, active_students: 900, reached: false, will_exceed: false })).toBeNull();
    expect(planWarning({ cap: 100, active_students: 99, reached: false })).toBeNull();
  });
  it("warns at the limit, and for an import that would pass it", () => {
    expect(planWarning({ cap: 100, active_students: 100, reached: true })).toBe("reached");
    expect(planWarning({ cap: 100, active_students: 99, reached: false, after_import: 101, will_exceed: true })).toBe("willExceed");
    expect(planWarning({ cap: 100, active_students: 99, reached: false, after_import: 100, will_exceed: false })).toBeNull();
  });
});
