// Which host serves the Super Admin console (RULES R9: never reachable from a school's portal).
// API mode: `/platform/**` is served only on PLATFORM_HOST (dev: platform.localhost); every other host gets 404,
// and the platform host serves nothing but `/platform/**`. No PLATFORM_HOST set = console off.
// Only the Host header counts: X-Forwarded-Host is client-controlled unless the edge overwrites it.

/** "Platform.Localhost:3200" -> "platform.localhost" */
export function hostName(hostHeader: string | null | undefined): string {
  return (hostHeader ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
}

export function isPlatformHost(hostHeader: string | null | undefined, configured: string | undefined = process.env.PLATFORM_HOST): boolean {
  const want = hostName(configured);
  return want !== "" && hostName(hostHeader) === want;
}

export const isPlatformPath = (pathname: string) => pathname === "/platform" || pathname.startsWith("/platform/");
