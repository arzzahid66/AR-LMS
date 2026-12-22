import { describe, expect, it, vi } from "vitest";
import { devTenantHeader } from "./dev-tenant-header";

describe("devTenantHeader (security C3)", () => {
  it("needs both FSS_DEV_TENANT_HEADER=1 and FSS_ENV=local", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(devTenantHeader({ FSS_DEV_TENANT_HEADER: "1", FSS_ENV: "local" })).toBe(true);
    expect(devTenantHeader({ FSS_DEV_TENANT_HEADER: "1" })).toBe(false);
    expect(devTenantHeader({ FSS_DEV_TENANT_HEADER: "1", FSS_ENV: "production" })).toBe(false);
    expect(devTenantHeader({ FSS_ENV: "local" })).toBe(false);
    expect(devTenantHeader({})).toBe(false);
    expect(log).toHaveBeenCalledTimes(1); // refused flag is logged once
    log.mockRestore();
  });
});
