import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { createSchoolSchema, flagSchema, loginSchema, planSchema, reasonSchema, totpSchema } from "./schemas";

const t = getT();
const school = { slug: "al-noor", host: "", name: "Al Noor", short_name: "", primary_color: "#1d4ed8", primary_foreground_color: "#ffffff", status: "trial", plan_id: "", admin_username: "admin", admin_email: "" };

describe("platform schemas", () => {
  it("code is exactly 6 digits", () => {
    expect(totpSchema(t).safeParse({ code: "123456" }).success).toBe(true);
    expect(totpSchema(t).safeParse({ code: "12345" }).success).toBe(false);
    expect(totpSchema(t).safeParse({ code: "12345a" }).success).toBe(false);
  });
  it("login needs email and password", () => {
    expect(loginSchema(t).safeParse({ email: "", password: "x" }).success).toBe(false);
    expect(loginSchema(t).safeParse({ email: "a@b.pk", password: "" }).success).toBe(false);
  });
  it("reason needs 3 characters", () => {
    expect(reasonSchema(t).safeParse({ reason: " ab " }).success).toBe(false);
    expect(reasonSchema(t).safeParse({ reason: "unpaid" }).success).toBe(true);
  });
  it("school: empty optional fields become undefined; bad slug, host, colour refused", () => {
    const ok = createSchoolSchema(t).safeParse(school);
    expect(ok.success && ok.data.host).toBeUndefined();
    for (const bad of [{ slug: "Al_Noor" }, { slug: "-x" }, { host: "http://x.pk" }, { primary_color: "blue" }, { admin_username: "a b" }, { status: "suspended" }]) {
      expect(createSchoolSchema(t).safeParse({ ...school, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it("plan key, cap and flag key", () => {
    expect(planSchema(t, true).safeParse({ key: "basic", name: "Basic", students_cap: "500" }).success).toBe(true);
    expect(planSchema(t, true).safeParse({ key: "B", name: "Basic", students_cap: "500" }).success).toBe(false);
    expect(planSchema(t, false).safeParse({ name: "Basic", students_cap: "-1" }).success).toBe(false);
    expect(flagSchema(t).safeParse({ key: "fees_online", description: "" }).success).toBe(true);
    expect(flagSchema(t).safeParse({ key: "Fees.online", description: "" }).success).toBe(false);
  });
});
