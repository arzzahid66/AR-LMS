import { describe, expect, it } from "vitest";
import { USERNAME_RE, hasParentRole, isParentOnly } from "./rules";

describe("who is a parent", () => {
  it("sends only a user with nothing but the parent role to the parent app", () => {
    expect(isParentOnly([{ key: "parent" }])).toBe(true);
    expect(isParentOnly([{ key: "parent" }, { key: "teacher" }])).toBe(false);
    expect(isParentOnly([{ key: "admin" }])).toBe(false);
    expect(isParentOnly([])).toBe(false);
    expect(hasParentRole([{ key: "teacher" }, { key: "parent" }])).toBe(true);
  });

  it("accepts the usernames the API accepts", () => {
    expect(USERNAME_RE.test("03001234567")).toBe(true);
    expect(USERNAME_RE.test("fam-00012")).toBe(true);
    for (const bad of ["", "two words", "a".repeat(65), "x/y"]) expect(USERNAME_RE.test(bad), bad).toBe(false);
  });
});
