import { expect, test, type APIRequestContext } from "@playwright/test";

// m1-platform-ui security fix (H1/M1): server actions are POSTable on any path with a Next-Action header,
// so platform actions must refuse on school hosts and school actions must refuse on the platform host.
const BASE = `http://localhost:${process.env.PORT ?? 3200}`;
const PLATFORM = "platform.localhost";

/** Find a server action id in the built chunks of a page (what an attacker can do on any host). */
async function actionId(request: APIRequestContext, page: string, host: string | null, name: string) {
  const headers: Record<string, string> = host ? { Host: host } : {};
  const html = await (await request.get(`${BASE}${page}`, { headers })).text();
  const srcs = [...html.matchAll(/\/_next\/static\/chunks\/[^"'\\]+\.js/g)].map((m) => m[0]);
  for (const src of new Set(srcs)) {
    const js = await (await request.get(`${BASE}${src}`)).text();
    const m = js.match(new RegExp(`createServerReference\\)?\\("([0-9a-f]{20,})"[^)]*?"${name}"`));
    if (m) return m[1];
  }
  throw new Error(`action id for ${name} not found`);
}

const post = (request: APIRequestContext, path: string, host: string | null, id: string) =>
  request.post(`${BASE}${path}`, {
    headers: { "Next-Action": id, "Content-Type": "text/plain;charset=UTF-8", ...(host ? { Host: host } : {}) },
    data: "[{},{}]",
    maxRedirects: 0,
  });

test("platform action is refused on school hosts and on the bare host", async ({ request }) => {
  const id = await actionId(request, "/platform/login", PLATFORM, "platformLogin");
  for (const [path, host] of [["/login", null], ["/admin", null], ["/login", "al-noor.localhost"]] as const) {
    const res = await post(request, path, host, id);
    // school pages no longer bundle the platform actions (409 "Server Action unavailable"); a 404 is the host guard.
    expect([404, 409], `${host ?? "localhost"}${path}`).toContain(res.status());
    expect(await res.text()).not.toContain("challenge");
  }
  // control: the same id on the platform host runs the action (not refused)
  const ok = await post(request, "/platform/login", PLATFORM, id);
  expect(ok.status()).not.toBe(404);
  expect(ok.status()).not.toBe(409);
});

test("school action is refused on the platform host", async ({ request }) => {
  const id = await actionId(request, "/login", null, "login");
  // Junk arguments: on a school host the action runs and throws (500); on the platform host the guard
  // redirects before touching the arguments or the API.
  const school = await post(request, "/login", null, id);
  expect(school.status()).toBe(500);
  // Also a /platform/* page that does not bundle the action: Next forwards it with Host rewritten (x-action-forwarded).
  for (const path of ["/platform/login", "/platform/schools", "/platform"]) {
    const platform = await post(request, path, PLATFORM, id);
    expect(platform.headers()["x-action-redirect"], path).toMatch(/^\/login(;|$)/);
    expect(await platform.text(), path).not.toMatch(/E\{"digest/);
  }
});

test("GET / on the platform host redirects to /platform (not 500)", async ({ request }) => {
  const res = await request.get(`${BASE}/`, { headers: { Host: PLATFORM }, maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(new URL(res.headers()["location"]).pathname).toBe("/platform");
});
