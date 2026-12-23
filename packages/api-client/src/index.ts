// Typed client for the FSS LMS API. Types are generated from openapi.json (see README.md);
// this file only wires them to openapi-fetch. Do not hand-write API types here.
import createClient from "openapi-fetch";
import type { components, paths } from "./schema";
import type { components as platformComponents, paths as platformPaths } from "./schema-platform";

export type { components, paths } from "./schema";
export type PublicTenant = components["schemas"]["PublicTenant"];
export type Branch = components["schemas"]["Branch"];
export type ApiError = components["schemas"]["ApiError"];

export function createApiClient(baseUrl: string, headers: Record<string, string> = {}) {
  return createClient<paths>({ baseUrl, headers });
}

export type ApiClient = ReturnType<typeof createApiClient>;

// Super Admin (platform) API: a separate service and schema (apps/api platform_main). `baseUrl` is the
// service root; paths already start with /platform/v1. Server-side use only (apps/web/lib/platform).
export type { platformComponents, platformPaths };

export function createPlatformClient(baseUrl: string, headers: Record<string, string> = {}) {
  return createClient<platformPaths>({ baseUrl, headers });
}

export type PlatformClient = ReturnType<typeof createPlatformClient>;
