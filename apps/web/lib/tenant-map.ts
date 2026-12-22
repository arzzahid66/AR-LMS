// What the web shell needs about the current school, and how it is built from the API
// (`GET /api/v1/tenant`, schema PublicTenant) or from the Phase 0A mocks. Pure: no Next.js imports.
import type { PublicTenant } from "@fss/api-client";
import type { ModuleKey, TenantContext } from "@/mocks/tenants";

/** Module keys the web knows about. API keys outside this list are ignored (no menu for them yet). */
export const MODULE_KEYS: readonly ModuleKey[] = ["students", "attendance", "fees", "announcements"];

/** Platform default theme (same neutral values as app/globals.css), used when a school has no branding. */
export const DEFAULT_PRIMARY = "#171717";
export const DEFAULT_PRIMARY_FOREGROUND = "#ffffff";

export type ShellTenant = {
  /** `slug` is not in the API response: it is the school the web asked for (cookie / host). */
  tenant: { slug: string; name: string };
  branding: {
    short_name: string;
    logo_url: string | null;
    primary_color: string;
    primary_foreground_color: string;
    show_powered_by: boolean;
  };
  modules: { module_key: ModuleKey; enabled: boolean }[];
  feature_flags: string[];
};

const HEX = /^#[0-9a-fA-F]{6}$/;
// Colours go into CSS variables and the logo into <img src>: accept only plain values.
const safeColor = (value: string | null, fallback: string) => (value && HEX.test(value) ? value : fallback);
// Logo: same-origin paths only. Parsed (not a prefix regex), so "//host", "/\\host", any scheme
// (https:, javascript:, data:) and backslashes are rejected. Our storage host gets allow-listed
// here when object storage arrives.
const LOGO_BASE = "https://base.invalid";
function safeLogo(value: string | null): string | null {
  if (!value || !value.startsWith("/") || value.includes("\\")) return null;
  try {
    const url = new URL(value, LOGO_BASE);
    return url.origin === LOGO_BASE ? `${url.pathname}${url.search}` : null;
  } catch {
    return null;
  }
}

export function fromPublicTenant(slug: string, api: PublicTenant): ShellTenant {
  const on = new Set(api.modules);
  return {
    tenant: { slug, name: api.name },
    branding: {
      short_name: api.short_name,
      logo_url: safeLogo(api.logo_url),
      primary_color: safeColor(api.primary_color, DEFAULT_PRIMARY),
      primary_foreground_color: safeColor(api.primary_foreground_color, DEFAULT_PRIMARY_FOREGROUND),
      show_powered_by: api.show_powered_by,
    },
    modules: MODULE_KEYS.map((key) => ({ module_key: key, enabled: on.has(key) })),
    feature_flags: [...api.feature_flags],
  };
}

export function fromMock(ctx: TenantContext): ShellTenant {
  return {
    tenant: { slug: ctx.tenant.slug, name: ctx.tenant.name },
    branding: {
      short_name: ctx.branding.short_name,
      logo_url: ctx.branding.logo_url,
      primary_color: ctx.branding.primary_color,
      primary_foreground_color: ctx.branding.primary_foreground_color,
      show_powered_by: ctx.branding.show_powered_by,
    },
    modules: ctx.modules.map((m) => ({ module_key: m.module_key, enabled: m.enabled })),
    feature_flags: [],
  };
}
