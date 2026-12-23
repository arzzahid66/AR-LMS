import { describe, expect, it } from "vitest";
import { hostName, isPlatformHost, isPlatformPath } from "./host";

describe("platform host", () => {
  it("ignores port, case and trailing dot", () => {
    expect(hostName("Platform.Localhost:3200")).toBe("platform.localhost");
    expect(hostName("platform.example.pk.")).toBe("platform.example.pk");
  });
  it("matches only the configured host", () => {
    expect(isPlatformHost("platform.localhost:3200", "platform.localhost")).toBe(true);
    expect(isPlatformHost("al-noor.localhost:3200", "platform.localhost")).toBe(false);
    expect(isPlatformHost("evil-platform.localhost", "platform.localhost")).toBe(false);
  });
  it("console is off when no host is configured", () => {
    expect(isPlatformHost("platform.localhost", undefined)).toBe(false);
    expect(isPlatformHost("", "")).toBe(false);
  });
  it("recognises platform paths", () => {
    expect(isPlatformPath("/platform")).toBe(true);
    expect(isPlatformPath("/platform/schools")).toBe(true);
    expect(isPlatformPath("/platformx")).toBe(false);
    expect(isPlatformPath("/login")).toBe(false);
  });
});
