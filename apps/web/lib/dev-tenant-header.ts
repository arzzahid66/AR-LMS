let warnedDevHeader = false;
/**
 * X-Tenant is dev only (security C3): it needs FSS_DEV_TENANT_HEADER=1 *and* FSS_ENV=local
 * (`next start` runs with NODE_ENV=production locally too, so NODE_ENV can't tell). The flag alone,
 * e.g. set by mistake on a deployed server, is refused with a server log.
 */
export function devTenantHeader(env: Record<string, string | undefined> = process.env): boolean {
  if (env.FSS_DEV_TENANT_HEADER !== "1") return false;
  if (env.FSS_ENV === "local") return true;
  if (!warnedDevHeader) {
    warnedDevHeader = true;
    console.error("FSS_DEV_TENANT_HEADER=1 ignored: X-Tenant is only sent when FSS_ENV=local");
  }
  return false;
}
