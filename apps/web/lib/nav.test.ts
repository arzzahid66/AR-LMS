import { describe, expect, it } from "vitest";
import { navFor } from "./nav";

describe("navFor", () => {
  it("hides modules that are off for the school", () => {
    const hrefs = navFor("admin", ["students", "attendance"]).map((i) => i.href);
    expect(hrefs).toEqual(["/admin", "/admin/students", "/admin/attendance", "/admin/settings"]);
  });

  it("gives the accountant a smaller menu in the admin area", () => {
    const hrefs = navFor("accountant", ["students", "attendance", "fees", "announcements"]).map((i) => i.href);
    expect(hrefs).toEqual(["/admin", "/admin/fees", "/admin/students"]);
  });

  it("platform menu does not depend on school modules", () => {
    expect(navFor("super_admin", []).map((i) => i.href)).toEqual([
      "/platform",
      "/platform/schools",
      "/platform/feature-flags",
    ]);
  });
});
