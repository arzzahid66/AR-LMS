import { describe, expect, it } from "vitest";
import type { PublicTenant } from "@fss/api-client";
import { mockTenants } from "@/mocks/tenants";
import { DEFAULT_PRIMARY, DEFAULT_PRIMARY_FOREGROUND, fromMock, fromPublicTenant } from "./tenant-map";

// Same shape as the backend handoff example for GET /api/v1/tenant.
const alNoor: PublicTenant = {
  name: "Al-Noor Public School",
  short_name: "Al-Noor",
  logo_url: "/mock/logos/al-noor.svg",
  primary_color: "#15803d",
  primary_foreground_color: "#ffffff",
  show_powered_by: true,
  modules: ["attendance", "fees", "students"],
  feature_flags: ["dashboard_v2"],
};

describe("fromPublicTenant", () => {
  it("maps name, branding, modules and flags; slug comes from the request", () => {
    const shell = fromPublicTenant("al-noor", alNoor);
    expect(shell.tenant).toEqual({ slug: "al-noor", name: "Al-Noor Public School" });
    expect(shell.branding).toEqual({
      short_name: "Al-Noor",
      logo_url: "/mock/logos/al-noor.svg",
      primary_color: "#15803d",
      primary_foreground_color: "#ffffff",
      show_powered_by: true,
    });
    expect(shell.modules).toEqual([
      { module_key: "students", enabled: true },
      { module_key: "attendance", enabled: true },
      { module_key: "fees", enabled: true },
      { module_key: "announcements", enabled: false },
    ]);
    expect(shell.feature_flags).toEqual(["dashboard_v2"]);
  });

  it("null branding fields fall back to the platform default theme and no logo", () => {
    const shell = fromPublicTenant("x", { ...alNoor, logo_url: null, primary_color: null, primary_foreground_color: null });
    expect(shell.branding.logo_url).toBeNull();
    expect(shell.branding.primary_color).toBe(DEFAULT_PRIMARY);
    expect(shell.branding.primary_foreground_color).toBe(DEFAULT_PRIMARY_FOREGROUND);
  });

  it("ignores unknown module keys and unsafe colour / logo values", () => {
    const shell = fromPublicTenant("x", {
      ...alNoor,
      modules: ["transport", "fees"],
      primary_color: "red; background: url(x)",
      logo_url: "javascript:alert(1)",
    });
    expect(shell.modules.filter((m) => m.enabled).map((m) => m.module_key)).toEqual(["fees"]);
    expect(shell.branding.primary_color).toBe(DEFAULT_PRIMARY);
    expect(shell.branding.logo_url).toBeNull();
  });

  it("logo: only same-origin paths (security C1)", () => {
    const logo = (logo_url: string) => fromPublicTenant("x", { ...alNoor, logo_url }).branding.logo_url;
    for (const bad of [
      "/\\evil.example/x.png",
      "//evil.example/x.png",
      "https://evil.example/x.png",
      "javascript:alert(1)",
      "data:image/svg+xml;base64,PHN2Zy8+",
      "/\t/evil.example/x.png",
      "mock/logos/al-noor.svg",
    ]) {
      expect(logo(bad), bad).toBeNull();
    }
    expect(logo("/mock/logos/al-noor.svg")).toBe("/mock/logos/al-noor.svg");
  });
});

describe("fromMock", () => {
  it("gives the same shell shape for the mock schools", () => {
    const shell = fromMock(mockTenants[1]);
    expect(shell.tenant).toEqual({ slug: "city-grammar", name: "City Grammar School" });
    expect(shell.modules.find((m) => m.module_key === "fees")?.enabled).toBe(false);
    expect(shell.feature_flags).toEqual([]);
  });
});
