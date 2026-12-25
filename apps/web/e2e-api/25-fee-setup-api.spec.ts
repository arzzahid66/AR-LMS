import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Class fees page: a class's form is built only when the class is first opened. Open, type, close, reopen,
// keyboard, a page whose script is late, a lost connection, a double click, and the same numbers of heads and
// classes after a save. Written in city-grammar; its fees module is put back as it was.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const CLASS = `Setup ${RUN}`;
const HEAD = `Setup Fee ${RUN}`;

test.describe.configure({ mode: "serial" });

let token = "";
let classId = "";
let headId = "";
let restore: (() => Promise<void>) | null = null;
let console_: APIRequestContext | null = null;

async function api(request: APIRequestContext, method: string, path: string, data?: unknown) {
  const headers: Record<string, string> = { "X-Tenant": S };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await request.fetch(`${API}/api/v1${path}`, { method, headers, data });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
}

function totp(): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [..."JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"].map((c) => A.indexOf(c).toString(2).padStart(5, "0")).join(""); // seed fixture
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(msg).digest();
  return String((h.readUInt32BE(h[h.length - 1]! & 0xf) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

async function feesOn(request: APIRequestContext) {
  let t = "";
  for (let attempt = 0; attempt < 3 && !t; attempt++) {
    const step = await request.post(`${PLAT}/platform/v1/auth/login`, { data: { email: "super@fss.localhost", password: "fss-dev-super-2026" } });
    expect(step.status()).toBe(200);
    const res = await request.post(`${PLAT}/platform/v1/auth/totp`, { data: { challenge_token: (await step.json()).challenge_token, code: totp() } });
    if (res.ok()) t = (await res.json()).access_token;
    else await new Promise((done) => setTimeout(done, 31_000 - (Date.now() % 30_000))); // code already used
  }
  const headers = { Authorization: `Bearer ${t}` };
  const list = await (await request.get(`${PLAT}/platform/v1/schools`, { headers })).json();
  const school = ((list.items ?? list) as { id: string; slug: string }[]).find((s) => s.slug === S)!;
  const detail = await (await request.get(`${PLAT}/platform/v1/schools/${school.id}`, { headers })).json();
  const fees = (detail.modules as { module_key: string; enabled: boolean; limits: Record<string, unknown> }[]).find((m) => m.module_key === "fees")!;
  const set = async (enabled: boolean) => {
    const res = await request.put(`${PLAT}/platform/v1/schools/${school.id}/modules/fees`, { headers, data: { enabled, limits: fees.limits } });
    expect(res.status()).toBe(200);
  };
  await set(true);
  return () => set(fees.enabled);
}

async function open(page: Page) {
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/admin/fees/setup");
}

const classBox = (page: Page) => page.locator("details", { has: page.locator("summary", { hasText: CLASS }) });
const amount = (page: Page) => classBox(page).getByLabel(HEAD, { exact: false });
const save = (page: Page) => classBox(page).getByRole("button", { name: "Save class fees" });
const counts = async (request: APIRequestContext) => ({
  heads: ((await api(request, "GET", "/fees/heads")) as unknown[]).length,
  classes: ((await api(request, "GET", "/fees/structures")) as unknown[]).length,
});
const saved = async (request: APIRequestContext) =>
  ((await api(request, "GET", "/fees/structures")) as { class_id: string; items: { fee_head_id: string; amount_minor: number }[] }[])
    .find((c) => c.class_id === classId)!
    .items.map((i) => `${i.fee_head_id}:${i.amount_minor}`);

test.beforeAll(async ({ playwright, request }) => {
  test.setTimeout(150_000);
  console_ = await playwright.request.newContext();
  restore = await feesOn(console_);
  token = (await api(request, "POST", "/auth/login", { username: "admin", password: PW })).access_token;
  const branches = (await api(request, "GET", "/branches")) as { id: string; is_main: boolean }[];
  classId = (await api(request, "POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branches.find((b) => b.is_main)!.id })).id;
  headId = (await api(request, "POST", "/fees/heads", { name: HEAD, frequency: "monthly" })).id;
});

test.afterAll(async () => {
  await restore?.();
  await console_?.dispose();
});

test("a closed class has no form; keyboard opens and closes it and keeps what was typed", async ({ page }) => {
  await open(page);
  const summary = classBox(page).locator("summary");
  await expect(summary).toContainText("Fee heads set: 0");
  await expect(classBox(page).locator("input")).toHaveCount(0);
  await expect(summary).toBeVisible(); // still streaming in: a hidden element cannot take focus
  await summary.focus();
  await page.keyboard.press("Enter");
  await amount(page).fill("1234.56");
  await summary.focus();
  await page.keyboard.press("Space");
  await expect(amount(page)).toBeHidden();
  await page.keyboard.press("Space");
  await expect(amount(page)).toHaveValue("1234.56");
  await summary.click();
  await summary.click();
  await expect(amount(page)).toHaveValue("1234.56");
});

test("a class opened before the page's script has loaded still gets its form", async ({ page }) => {
  await open(page);
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(/_next\/static\/.*\.js/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/admin/fees/setup", { waitUntil: "commit" });
  await classBox(page).locator("summary").click();
  await expect(classBox(page)).toHaveAttribute("open", "");
  await expect(classBox(page).locator("input")).toHaveCount(0); // no script yet
  release();
  await expect(amount(page)).toBeVisible({ timeout: 15_000 });
});

test("wrong amount, no connection, then a double click: one save, nothing else changed", async ({ page, context, request }) => {
  const before = await counts(request);
  await open(page);
  await classBox(page).locator("summary").click();

  await amount(page).fill("abc");
  await save(page).click();
  await expect(amount(page)).toHaveAttribute("aria-invalid", "true");
  await expect(amount(page)).toHaveValue("abc");
  expect(await saved(request)).toEqual([]);

  await amount(page).fill("1500.50");
  await context.setOffline(true);
  await save(page).click();
  await expect(classBox(page)).toContainText("No answer, so we do not know if this was done");
  await expect(amount(page)).toHaveValue("1500.50");
  await expect(page).toHaveURL(/\/admin\/fees\/setup$/);
  expect(await saved(request)).toEqual([]);

  await context.setOffline(false);
  await save(page).dblclick();
  await expect(classBox(page).getByRole("status")).toContainText("Saved.");
  await expect(classBox(page)).toHaveAttribute("open", "");
  await expect(classBox(page).locator("summary")).toContainText("Fee heads set: 1");
  expect(await saved(request)).toEqual([`${headId}:150050`]);
  expect(await counts(request)).toEqual(before);

  await page.reload();
  await expect(classBox(page).locator("input")).toHaveCount(0);
  await classBox(page).locator("summary").click();
  await expect(amount(page)).toHaveValue(/^1,?500\.50$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
