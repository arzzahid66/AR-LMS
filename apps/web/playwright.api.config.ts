import { defineConfig, devices } from "@playwright/test";

// API mode: the web shell reads the school from the real API (dev stack). Not part of `pnpm e2e`.
// Needs: `make dev && make migrate && make seed` with the dev env exported, incl. JWT_SECRET and APP_ENV=local
// (docs/handoffs/0b-api-client.md, m1-auth.md). e2e-api/auth-api.spec.ts changes dev users' passwords:
// reset them afterwards as described in docs/handoffs/m1-auth.md (## Frontend).
// Run: `pnpm --filter web e2e:api` (builds, then starts next on :3200 with API_URL + FSS_DEV_TENANT_HEADER=1 + FSS_ENV=local).
const PORT = Number(process.env.PORT ?? 3200); // PORT=3210 when 3200 is taken by another app

// The defaults are the dev stack. A run against another stack must name both APIs, otherwise a spec could
// change schools on the dev stack through the platform API (it happened: spec 14, 2026-12-26).
const platform = process.env.PLATFORM_URL || process.env.PLATFORM_API_URL;
if (platform) process.env.PLATFORM_URL = process.env.PLATFORM_API_URL = platform; // specs read the first, the web app the second
if (!process.env.API_URL !== !platform) {
  throw new Error("Set API_URL and PLATFORM_URL together (your own stack), or neither (the dev stack).");
}

export default defineConfig({
  testDir: "./e2e-api",
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}`, ...devices["Desktop Chrome"], viewport: { width: 360, height: 800 } },
  webServer: {
    command: `pnpm build && pnpm start -p ${PORT}`,
    url: `http://localhost:${PORT}/login`, // 200 even when the API is down (error page)
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      API_URL: process.env.API_URL ?? "http://127.0.0.1:8000",
      // Super Admin console: own host + own API (m1-platform-ui). Chromium resolves *.localhost to loopback.
      PLATFORM_API_URL: process.env.PLATFORM_API_URL ?? "http://127.0.0.1:8001",
      PLATFORM_HOST: "platform.localhost",
      FSS_DEV_TENANT_HEADER: "1",
      FSS_ENV: "local",
    },
  },
});
