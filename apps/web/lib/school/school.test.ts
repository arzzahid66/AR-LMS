import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { schoolErrorKey } from "./errors";
import { branchChoices, can, extraPermissions, groupPermissions, submittedPermissions, roleKeyFromName, settingsItems } from "./permissions";
import { branchSchema, roleSchema, sessionSchema, userSchema } from "./schemas";
import { generateTempPassword } from "./temp-password";

const t = getT("en");

describe("settingsItems", () => {
  it("shows an area only with its view permission", () => {
    expect(settingsItems(["users.view", "branches.view"]).map((i) => i.section)).toEqual(["users", "branches"]);
    expect(settingsItems(["fees.view", "students.view"])).toEqual([]);
    expect(can(["users.view"], "users.manage")).toBe(false);
  });
});

describe("groupPermissions", () => {
  it("makes one row per area with view and manage keys", () => {
    const rows = groupPermissions(["users.view", "users.manage", "fees.view", "bogus", "x.delete"]);
    expect(rows.map((r) => r.area)).toEqual(["users", "fees"]);
    expect(rows[0]).toMatchObject({ view: "users.view", manage: "users.manage" });
    expect(rows[1].manage).toBeUndefined();
  });
});

describe("other permissions", () => {
  const keys = ["fees.view", "fees.reverse", "fees.waive", "fees.approve", "library.export"];
  it("every key that is not view or manage gets its own box, known or not", () => {
    expect(extraPermissions(keys).map((x) => x.key)).toEqual(["fees.reverse", "fees.waive", "fees.approve", "library.export"]);
    expect(extraPermissions(keys).at(-1)).toMatchObject({ area: "library", action: "export", actionKey: null });
  });
  it("saving sends every ticked key, whatever its action", () => {
    expect(submittedPermissions([...keys, "fees.view", ""])).toEqual(keys);
  });
});

describe("branchChoices", () => {
  const all = [{ id: "a" }, { id: "b" }];
  it("null scope offers every branch, otherwise only the allowed ones", () => {
    expect(branchChoices(null, all)).toHaveLength(2);
    expect(branchChoices(["b"], all)).toEqual([{ id: "b" }]);
    expect(branchChoices([], all)).toEqual([]);
  });
});

describe("roleKeyFromName", () => {
  it("builds an API-valid key", () => {
    expect(roleKeyFromName("Front Desk")).toBe("front_desk");
    expect(roleKeyFromName("  3rd shift ")).toBe("r_3rd_shift");
    expect(roleKeyFromName("!!!")).toBeNull();
    expect(roleKeyFromName("a")).toBe("a_x");
    expect(roleKeyFromName("x".repeat(80))!.length).toBeLessThanOrEqual(40);
    for (const n of ["Front Desk", "3rd shift", "a", "Library & Labs"]) expect(roleKeyFromName(n)).toMatch(/^[a-z][a-z0-9_]{1,39}$/);
  });
});

describe("schemas", () => {
  it("user: username rules match the API", () => {
    const s = userSchema(t);
    expect(s.safeParse({ username: "ali.khan", email: "", phone: "" }).success).toBe(true);
    expect(s.safeParse({ username: "bad name", email: "", phone: "" }).success).toBe(false);
    expect(s.safeParse({ username: "a".repeat(65), email: "", phone: "" }).success).toBe(false);
    expect(s.safeParse({ username: "ali", email: "nope", phone: "" }).success).toBe(false);
  });
  it("role, branch and session", () => {
    expect(roleSchema(t).safeParse({ name: "Front Desk" }).success).toBe(true);
    expect(roleSchema(t).safeParse({ name: "!!!" }).success).toBe(false);
    expect(branchSchema(t).safeParse({ name: "x".repeat(201), address: "" }).success).toBe(false);
    const ok = { name: "2026-27", starts_on: "2026-04-01", ends_on: "2027-03-31" };
    expect(sessionSchema(t).safeParse(ok).success).toBe(true);
    expect(sessionSchema(t).safeParse({ ...ok, ends_on: "2026-04-01" }).success).toBe(false);
    expect(sessionSchema(t).safeParse({ ...ok, starts_on: "2026-02-30" }).success).toBe(false);
  });
});

describe("generateTempPassword", () => {
  it("is 14 characters, differs between calls and avoids the username", () => {
    const a = generateTempPassword("ali");
    expect(a).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    expect(generateTempPassword("ali")).not.toBe(a);
    let n = 0;
    const pick = (max: number) => (n++ < 4 ? 0 : max - 1); // first group "aaaa" contains the username
    expect(generateTempPassword("aaaa", pick)).not.toContain("aaaa");
  });
});

describe("schoolErrorKey", () => {
  it("maps known API refusals and leaves unknown ones", () => {
    expect(schoolErrorKey("cannot disable the last active admin")).toBe("sch.err.lastAdmin");
    expect(schoolErrorKey("You cannot change your own access")).toBe("sch.err.self");
    expect(schoolErrorKey("something new")).toBeNull();
  });
});
