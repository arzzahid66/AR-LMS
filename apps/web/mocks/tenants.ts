// Mock tenant data for the Phase 0A prototype.
// Shaped like the planned control-DB tables (docs/DB-ARCHITECTURE.md §5, RULES R9):
// tenants, tenant_branding, tenant_modules. Replace with the generated API client in Phase 0B.

export type TenantStatus = "trial" | "active" | "suspended";

export type ModuleKey = "students" | "attendance" | "fees" | "announcements";

export type Tenant = {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  timezone: string;
  currency: string;
};

export type TenantBranding = {
  tenant_id: string;
  short_name: string;
  logo_url: string;
  primary_color: string;
  primary_foreground_color: string;
  show_powered_by: boolean;
};

export type TenantModule = {
  tenant_id: string;
  module_key: ModuleKey;
  enabled: boolean;
  limits: Record<string, number>;
};

/** What the web app needs about the current school (planned: one public API call by host). */
export type TenantContext = {
  tenant: Tenant;
  branding: TenantBranding;
  modules: TenantModule[];
};

const AL_NOOR_ID = "6b1d2c1e-0000-4000-8000-000000000001";
const CITY_GRAMMAR_ID = "6b1d2c1e-0000-4000-8000-000000000002";

export const mockTenants: TenantContext[] = [
  {
    tenant: {
      id: AL_NOOR_ID,
      slug: "al-noor",
      name: "Al-Noor Public School",
      status: "active",
      timezone: "Asia/Karachi",
      currency: "PKR",
    },
    branding: {
      tenant_id: AL_NOOR_ID,
      short_name: "Al-Noor",
      logo_url: "/mock/logos/al-noor.svg",
      primary_color: "#15803d",
      primary_foreground_color: "#ffffff",
      show_powered_by: true,
    },
    modules: [
      { tenant_id: AL_NOOR_ID, module_key: "students", enabled: true, limits: { students_cap: 1500 } },
      { tenant_id: AL_NOOR_ID, module_key: "attendance", enabled: true, limits: {} },
      { tenant_id: AL_NOOR_ID, module_key: "fees", enabled: true, limits: {} },
      { tenant_id: AL_NOOR_ID, module_key: "announcements", enabled: false, limits: {} },
    ],
  },
  {
    tenant: {
      id: CITY_GRAMMAR_ID,
      slug: "city-grammar",
      name: "City Grammar School",
      status: "trial",
      timezone: "Asia/Karachi",
      currency: "PKR",
    },
    branding: {
      tenant_id: CITY_GRAMMAR_ID,
      short_name: "City Grammar",
      logo_url: "/mock/logos/city-grammar.svg",
      primary_color: "#1d4ed8",
      primary_foreground_color: "#ffffff",
      show_powered_by: false,
    },
    modules: [
      { tenant_id: CITY_GRAMMAR_ID, module_key: "students", enabled: true, limits: { students_cap: 1000 } },
      { tenant_id: CITY_GRAMMAR_ID, module_key: "attendance", enabled: true, limits: {} },
      { tenant_id: CITY_GRAMMAR_ID, module_key: "fees", enabled: false, limits: {} },
      { tenant_id: CITY_GRAMMAR_ID, module_key: "announcements", enabled: true, limits: {} },
    ],
  },
];
