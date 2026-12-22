// Typed client for the FSS LMS API. Types are generated from openapi.json (see README.md);
// this file only wires them to openapi-fetch. Do not hand-write API types here.
import createClient from "openapi-fetch";
import type { components, paths } from "./schema";

export type { components, paths } from "./schema";
export type PublicTenant = components["schemas"]["PublicTenant"];
export type Branch = components["schemas"]["Branch"];
export type ApiError = components["schemas"]["ApiError"];

export function createApiClient(baseUrl: string, headers: Record<string, string> = {}) {
  return createClient<paths>({ baseUrl, headers });
}

export type ApiClient = ReturnType<typeof createApiClient>;
