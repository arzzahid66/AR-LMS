import { cookies } from "next/headers";
import { mockTenants, type ModuleKey, type TenantContext } from "@/mocks/tenants";

// Prototype only: the school comes from `?school=<slug>` (saved in this cookie by proxy.ts).
// In Phase 0B the API resolves the school from the host (subdomain/custom domain).
export const SCHOOL_COOKIE = "fss_school";

export function findTenant(slug: string | undefined): TenantContext | undefined {
  return mockTenants.find((t) => t.tenant.slug === slug);
}

export async function getCurrentTenant(): Promise<TenantContext> {
  const slug = (await cookies()).get(SCHOOL_COOKIE)?.value;
  return findTenant(slug) ?? mockTenants[0];
}

export function enabledModules(ctx: TenantContext): ModuleKey[] {
  return ctx.modules.filter((m) => m.enabled).map((m) => m.module_key);
}
