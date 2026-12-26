import { execSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

// M3: parent alerts at 360px. The push manager is a stub in the page (no push service is ever called); the
// service worker itself is real and is given a push by the browser's devtools. Turns the flag on and off and
// adds people to al-noor: throwaway database only. QA_PSQL = a psql command. API_CONTAINER (optional) =
// the API container, stopped for the "API is down" sign-out. SHOTS_DIR = screenshots.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PORT = process.env.PORT ?? "3200";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const OWN = "Parent-own-pass-77!";
const SHOTS = process.env.SHOTS_DIR;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
// The full Chromium build: the headless shell has no notifications.
test.use({ channel: "chromium" });
test.describe.configure({ mode: "serial", timeout: 120_000 });

const fakeKeys = () => {
  const ec = createECDH("prime256v1");
  ec.generateKeys();
  return { p256dh: ec.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
};

let api: APIRequestContext;
let admin = "";
const parents = { a: "", b: "" };
let child = { id: "", name: "" };
let unreached = { name: "" };
let section = "";

async function call(method: string, path: string, data?: unknown, token = admin) {
  const res = await api.fetch(`${API}/api/v1${path}`, { method, data, headers: { "X-Tenant": S, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const token = async (username: string, password: string) => (await call("POST", "/auth/login", { username, password }, "")).access_token as string;
const settingsOf = async (parent: string) => call("GET", "/parent/alerts", undefined, await token(parent, OWN));
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const flag = (on: boolean) =>
  sql(
    on
      ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'attendance_alerts' ON CONFLICT DO NOTHING;"
      : "DELETE FROM feature_flag_tenants WHERE flag_key = 'attendance_alerts' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  );

async function makeLogin(guardian: string, username: string) {
  const temporary = (await call("POST", `/students/guardians/${guardian}/login`, { username })).temporary_password as string;
  await call("POST", "/auth/change-password", { current_password: temporary, new_password: OWN }, await token(username, temporary));
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin", PW);
  sql("UPDATE feature_flags SET stage = 'pilot' WHERE key = 'attendance_alerts' AND stage = 'off';");
  flag(true);
  const branch = (await call("GET", "/branches")).find((b: { is_main: boolean }) => b.is_main).id;
  const klass = await call("POST", "/students/classes", { name: `Alerts ${RUN}`, level_order: 90, branch_id: branch });
  section = (await call("POST", "/students/sections", { name: "A", class_id: klass.id })).id;
  let roll = 0;
  const student = async (first: string, guardian: string) =>
    call("POST", "/students", { first_name: first, last_name: RUN, branch_id: branch, section_id: section, roll_no: ++roll, guardians: [{ first_name: guardian, last_name: RUN, relation: "father" }] });
  const mine = await student("Alertchild", "Alpha");
  child = { id: mine.id, name: `Alertchild ${RUN}` };
  const other = await student("Otherchild", "Beta");
  await student("Nologinchild", "Gamma");
  unreached = { name: `Nologinchild ${RUN}` };
  parents.a = `al-a-${RUN}`;
  parents.b = `al-b-${RUN}`;
  await makeLogin(mine.guardians[0].id, parents.a);
  await makeLogin(other.guardians[0].id, parents.b);
});

test.afterAll(async () => {
  flag(true);
  await api.dispose();
});

/** A push manager that lives in this page: what it "subscribes" is kept in localStorage under a test key. */
async function fakePush(context: BrowserContext, endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${RUN}-${Math.random().toString(36).slice(2)}`) {
  await context.grantPermissions(["notifications"]);
  await context.addInitScript(
    ({ endpoint, keys }) => {
      // Headless Chromium can report "denied" whatever the context grants.
      Object.defineProperty(Notification, "permission", { configurable: true, get: () => "granted" });
      Notification.requestPermission = async () => {
        (window as unknown as { asked: number }).asked = ((window as unknown as { asked?: number }).asked ?? 0) + 1;
        return "granted";
      };
      const make = (key: string) => ({
        endpoint,
        options: { userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key), (c) => c.charCodeAt(0)).buffer },
        toJSON: () => ({ endpoint, keys }),
        unsubscribe: async () => {
          localStorage.removeItem("fake_push");
          return true;
        },
      });
      PushManager.prototype.getSubscription = async () => {
        const key = localStorage.getItem("fake_push");
        return key ? (make(key) as unknown as PushSubscription) : null;
      };
      PushManager.prototype.subscribe = async (options) => {
        const key = btoa(String.fromCharCode(...new Uint8Array(options!.applicationServerKey as Uint8Array<ArrayBuffer>)));
        localStorage.setItem("fake_push", key);
        return make(key) as unknown as PushSubscription;
      };
    },
    { endpoint, keys: fakeKeys() },
  );
  return endpoint;
}
const subscribed = (page: Page) => page.evaluate(() => localStorage.getItem("fake_push") !== null);

async function signIn(page: Page, username: string, password = OWN, home: RegExp = /\/parent$/) {
  await page.goto(`/login?school=${S}`);
  await page.waitForLoadState("networkidle"); // the form sends this phone's push address once it has it
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(home);
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
const card = (page: Page) => page.getByTestId("alerts-card");
async function turnOn(page: Page) {
  await page.goto("/parent/more");
  await card(page).getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card(page)).toContainText("Alerts are on for this phone.");
}

test("the worker is served fresh, only to school hosts, and the manifest can be installed", async ({ request }) => {
  const res = await request.get("/sw.js");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("javascript");
  expect(res.headers()["cache-control"]).toContain("no-cache");
  expect(res.headers()["content-security-policy"]).toContain("default-src 'self'");
  expect((await request.get("/sw.js", { headers: { host: `platform.localhost:${PORT}` } })).status()).toBe(404);
  const manifest = await (await request.get(`/manifest/${S}`)).json();
  expect(manifest.display).toBe("standalone");
  expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
  // Sign-in and another site's pages cannot use the worker's route.
  expect((await request.post("/parent/alerts/phone", { data: {}, headers: { origin: "https://evil.example" } })).status()).toBe(403);
});

test("flag off: nothing about alerts anywhere", async ({ page, context }) => {
  await fakePush(context);
  flag(false);
  try {
    await signIn(page, parents.a);
    await expect(page.getByTestId("today-card")).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await page.goto("/parent/more");
    await expect(page.getByRole("button", { name: "Sign out" }).last()).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
    await context.clearCookies();
    await signIn(page, "admin", PW, /\/(home|admin)/);
    await page.goto("/admin/attendance");
    await expect(page.getByRole("heading", { name: "Attendance", level: 1 })).toBeVisible();
    await expect(page.getByTestId("alerts-panel")).toHaveCount(0);
  } finally {
    flag(true);
  }
});

test("home offers alerts once; More turns them on and off and mutes present", async ({ page, context }) => {
  await fakePush(context);
  await signIn(page, parents.a);
  await expect(card(page).getByRole("button", { name: "Turn on alerts" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { asked?: number }).asked ?? 0)).toBe(0); // only after a tap
  await noSideScroll(page);
  await shot(page, "home-hint");
  await card(page).getByRole("button", { name: "Not now" }).click();
  await expect(card(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("today-card")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(card(page)).toHaveCount(0);

  await turnOn(page);
  expect((await settingsOf(parents.a)).phones).toBe(1);
  await noSideScroll(page);
  await shot(page, "more-on");

  const mute = card(page).getByRole("switch", { name: 'Stop "present" alerts' });
  await mute.click();
  await expect(mute).toHaveAttribute("aria-checked", "true");
  await expect.poll(async () => (await settingsOf(parents.a)).mute_present).toBe(true);
  await page.reload();
  await expect(mute).toHaveAttribute("aria-checked", "true");
  await expect(card(page)).toContainText("Alerts are on for this phone.");
  await mute.click();
  await expect.poll(async () => (await settingsOf(parents.a)).mute_present).toBe(false);

  await card(page).getByRole("button", { name: "Turn off on this phone" }).click();
  await expect(card(page)).toContainText("Alerts are off on this phone.");
  await expect.poll(async () => (await settingsOf(parents.a)).phones).toBe(0);
  expect(await subscribed(page)).toBe(false);
});

test("the real service worker shows a pushed alert with the school's name and keeps nothing", async ({ page, context }) => {
  await fakePush(context);
  await signIn(page, parents.a);
  await turnOn(page);
  const cdp = await context.newCDPSession(page);
  const registrations: { registrationId: string; scopeURL: string }[] = [];
  cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => registrations.push(...e.registrations));
  await cdp.send("ServiceWorker.enable");
  await expect.poll(() => registrations.length).toBeGreaterThan(0);
  const payload = { v: 1, title: "Al Noor School", body: "Alertchild: present", icon: null, url: `/parent/attendance?child=${child.id}`, tag: `attendance-${child.id}-2026-01-01`, date: "2026-01-01" };
  await cdp.send("ServiceWorker.deliverPushMessage", { origin: new URL(page.url()).origin, registrationId: registrations[0]!.registrationId, data: JSON.stringify(payload) });
  const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag, data: n.data as unknown })));
  await expect.poll(shown).toEqual([{ title: "Al Noor School", body: "Alertchild: present", tag: payload.tag, data: { url: payload.url } }]);
  expect(await page.evaluate(async () => [(await caches.keys()).length, (await indexedDB.databases()).length])).toEqual([0, 0]);

  // The route the worker uses when the browser replaces a subscription: same login only.
  const post = (owner: string | null) =>
    page.evaluate(
      async ({ owner, keys }) => {
        const worker = (await navigator.serviceWorker.ready).active!;
        const body = { owner: owner ?? new URL(worker.scriptURL).searchParams.get("o"), endpoint: "https://fcm.googleapis.com/fcm/send/replaced", ...keys };
        return (await fetch("/parent/alerts/phone", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status;
      },
      { owner, keys: fakeKeys() },
    );
  expect(await post("al-noor:someone-else")).toBe(403);
  expect(await post(null)).toBe(204);
  // Once a sign-out has started (this tab or another), the worker's route refuses too.
  await context.addCookies([{ name: "fss_alerts_leaving", value: "1", url: new URL(page.url()).origin }]);
  expect(await post(null)).not.toBe(204);
  await context.clearCookies({ name: "fss_alerts_leaving" });
});

test("signing out stops the phone, also with an expired session and with the API down", async ({ page, context }) => {
  await fakePush(context);
  const signOut = () => page.getByRole("main").getByRole("button", { name: "Sign out" }).click();
  await signIn(page, parents.a);
  await turnOn(page);
  const before = (await settingsOf(parents.a)).phones as number;
  await signOut();
  await expect(page).toHaveURL(/\/login/);
  expect(await subscribed(page)).toBe(false);
  expect((await settingsOf(parents.a)).phones).toBe(before - 1);

  await signIn(page, parents.a);
  await turnOn(page);
  await context.clearCookies({ name: /^fss_(at|rt)$/ });
  await signOut();
  await expect(page).toHaveURL(/\/login/);
  expect(await subscribed(page)).toBe(false);

  // Only the access token has expired: it is refreshed first, so the server releases the phone too.
  await signIn(page, parents.a);
  await turnOn(page);
  const held = (await settingsOf(parents.a)).phones as number;
  await context.clearCookies({ name: "fss_at" });
  await signOut();
  await expect(page).toHaveURL(/\/login/);
  expect((await settingsOf(parents.a)).phones).toBe(held - 1);

  const container = process.env.API_CONTAINER;
  if (!container) return;
  await signIn(page, parents.a);
  await turnOn(page);
  execSync(`docker stop ${container}`);
  try {
    await signOut();
    await expect.poll(() => subscribed(page), { timeout: 30_000 }).toBe(false);
  } finally {
    execSync(`docker start ${container}`);
    await expect.poll(async () => (await api.get(`${API}/health`).catch(() => null))?.status(), { timeout: 60_000 }).toBe(200);
  }
});

test("the next login on the same phone never gets the former parent's alerts", async ({ page, context }) => {
  await fakePush(context);
  await signIn(page, parents.a);
  await turnOn(page);
  const mine = (await settingsOf(parents.a)).phones as number;

  // The session ends without a sign-out; the office signs in on this phone: the server releases it.
  await context.clearCookies({ name: /^fss_(at|rt)$/ });
  await signIn(page, "admin", PW, /\/(home|admin)/);
  expect((await settingsOf(parents.a)).phones).toBe(mine - 1);

  // Another parent: the browser drops the former subscription and does not take it over.
  await context.clearCookies({ name: /^fss_(at|rt)$/ });
  await signIn(page, parents.b);
  await expect.poll(() => subscribed(page)).toBe(false);
  expect((await settingsOf(parents.b)).phones).toBe(0);
  await page.goto("/parent/more");
  await expect(card(page)).toContainText("Alerts are off on this phone.");
});

test("blocked, not supported and iPhone each say what to do", async ({ browser }) => {
  const cases = [
    { name: "blocked", text: "Notifications are blocked.", script: () => Object.defineProperty(Notification, "permission", { get: () => "denied" }) },
    { name: "unsupported", text: "This browser cannot receive alerts.", script: () => void Reflect.deleteProperty(window, "PushManager") },
    { name: "ios", text: "first add this app to your Home Screen", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1", script: () => void Reflect.deleteProperty(window, "PushManager") },
  ];
  for (const c of cases) {
    const context = await browser.newContext({ viewport: { width: 360, height: 800 }, baseURL: `http://localhost:${PORT}`, userAgent: c.userAgent });
    await context.addInitScript(c.script);
    const page = await context.newPage();
    await signIn(page, parents.a);
    await page.goto("/parent/more");
    await expect(card(page), c.name).toContainText(c.text);
    await expect(card(page).getByRole("button", { name: "Turn on alerts" })).toHaveCount(0);
    await noSideScroll(page);
    await shot(page, `more-${c.name}`);
    await context.close();
  }
});

test("office: the day's alerts, who was not reached, and the waiting time", async ({ page }) => {
  // Parent A has a phone; parent B can sign in but has none; the third child's parent has no login.
  const a = await token(parents.a, OWN);
  await call("PUT", "/parent/alerts/phone", { endpoint: `https://fcm.googleapis.com/fcm/send/office-${RUN}`, ...fakeKeys() }, a);
  const sheet = (await call("GET", `/attendance/sections/${section}`)).students as { enrollment_id: string }[];
  const today = (await call("GET", "/attendance/sections")).today as string;
  await call("PUT", `/attendance/sections/${section}`, { date: today, records: sheet.map((s) => ({ enrollment_id: s.enrollment_id, status: "A" })) });

  await signIn(page, "admin", PW, /\/(home|admin)/);
  await page.goto("/admin/attendance");
  const panel = page.getByTestId("alerts-panel");
  await expect(panel).toContainText("Messages for this day");
  await expect(panel.getByRole("definition").first()).not.toHaveText("0"); // waiting
  await panel.getByText(/^Show students/).click();
  await expect(panel.getByRole("listitem").filter({ hasText: unreached.name })).toContainText("No parent login");
  await expect(panel.getByRole("listitem").filter({ hasText: `Otherchild ${RUN}` })).toContainText("No phone turned on");
  await expect(panel.getByRole("listitem").filter({ hasText: child.name })).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "office");

  sql(`UPDATE attendance_alerts SET state = 'failed' WHERE student_id = '${child.id}';`);
  await page.reload();
  await panel.getByText(/^Show students/).click();
  await expect(panel.getByRole("listitem").filter({ hasText: child.name })).toContainText("Alert failed");

  const minutes = panel.getByLabel("Minutes to wait before sending");
  await minutes.fill("31");
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByText("Enter a whole number from 0 to 30.")).toBeVisible();
  await minutes.fill("12");
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByText("Saved.")).toBeVisible();
  expect((await call("GET", "/attendance/alerts/settings")).undo_minutes).toBe(12);
  await noSideScroll(page);
  await call("PUT", "/attendance/alerts/settings", { undo_minutes: 5 });
});
