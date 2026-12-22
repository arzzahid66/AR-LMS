import { describe, expect, it } from "vitest";
import { mockFeatureFlagTenants, mockFeatureFlags, mockPlatformSchools } from "./platform";
import { mockTenants } from "./tenants";

describe("platform mocks", () => {
  it("keeps the two demo schools first and unchanged", () => {
    expect(mockPlatformSchools.slice(0, 2).map((s) => s.tenant)).toEqual(mockTenants.map((t) => t.tenant));
  });

  it("has unique slugs and ids, each with a plan and usage", () => {
    const slugs = mockPlatformSchools.map((s) => s.tenant.slug);
    const ids = mockPlatformSchools.map((s) => s.tenant.id);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of mockPlatformSchools) {
      expect(s.subscription.plan_id).toBeTruthy();
      expect(s.usage.last_activity_at).toBeTruthy();
    }
  });

  it("pilot schools point at real flags and schools", () => {
    const flagKeys = mockFeatureFlags.map((f) => f.key);
    const ids = mockPlatformSchools.map((s) => s.tenant.id);
    for (const ft of mockFeatureFlagTenants) {
      expect(flagKeys).toContain(ft.flag_key);
      expect(ids).toContain(ft.tenant_id);
    }
  });
});
