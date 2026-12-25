import { createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

// M1 slice 4: Super Admin console wired to the real platform API (:8001) through the web app on platform.localhost.
// Needs the dev stack + seed (docs/handoffs/m1-platform-ui.md). Creates one school, plan and flag per run (no delete API).
// The shared dev super admin is used; each TOTP code works once, so the spec logs in once and never repeats a 30s step.

const WEB = `http://platform.localhost:${process.env.PORT ?? 3200}`;
const SCHOOL_WEB = `http://localhost:${process.env.PORT ?? 3200}`;
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const EMAIL = "super@fss.localhost";
const PASSWORD = "fss-dev-super-2026"; // seed fixture
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"; // seed fixture TOTP secret
const RUN = Date.now().toString(36);
const SLUG = `ui-${RUN}`;
const NAME = `UI Test School ${RUN}`;
const PLAN_KEY = `ui_${RUN}`;
const FLAG = `ui_${RUN}`;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

function b32(s: string): Buffer {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s) bits += A.indexOf(c).toString(2).padStart(5, "0");
  const out: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function code(step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", b32(SECRET)).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, "0");
}
const currentStep = () => Math.floor(Date.now() / 30000);

let page: Page;
let temporaryPassword = "";
let schoolUrl = "";

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ viewport: { width: 360, height: 800 } })).newPage();
});
test.afterAll(async () => {
  await page.context().close();
});

// Switches and flag controls save through a server action (a POST): wait for it before reloading.
const saved = (action: () => Promise<unknown>) =>
  Promise.all([page.waitForResponse((r) => r.request().method() === "POST" && r.ok()), action()]);

const alert = () => page.locator('main [role="alert"]');

test("the console is 404 on a school host, and school pages are 404 on the platform host", async () => {
  for (const path of ["/platform", "/platform/login", "/platform/schools"]) {
    const res = await page.goto(`${SCHOOL_WEB}${path}`);
    expect(res?.status(), `school host ${path}`).toBe(404);
  }
  for (const path of ["/login", "/home", "/admin"]) {
    const res = await page.goto(`${WEB}${path}`);
    expect(res?.status(), `platform host ${path}`).toBe(404);
  }
});

test("signed out: console pages go to the platform login", async () => {
  for (const path of ["/platform", "/platform/schools", "/platform/plans", "/platform/audit", "/platform/feature-flags"]) {
    await page.goto(`${WEB}${path}`);
    await expect(page, path).toHaveURL(/\/platform\/login/);
    await expect(page.getByRole("heading", { name: "Super Admin sign in" })).toBeVisible();
  }
});

test("2-step login: wrong password, wrong code, then in", async () => {
  test.setTimeout(90_000); // the wait for a fresh code below can take 30s on its own
  await page.goto(`${WEB}/platform/login`);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill("wrong-password-1");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(alert()).toContainText("Email or password is wrong");

  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  const field = page.getByLabel("6-digit code");
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute("autocomplete", "one-time-code");

  await field.fill("12ab");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Enter the 6-digit code.")).toBeVisible();

  const wrong = code(currentStep() + 10); // far in the future: never valid now
  await field.fill(wrong);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(alert()).toContainText("wrong or already used");

  // a code works once: wait for a fresh 30-second step if this spec's previous run used the current one
  await page.waitForTimeout(30000 - (Date.now() % 30000) + 500); // fresh 30s step: the previous spec file may have used this one
  await field.fill(code(currentStep()));
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${WEB}/platform`, { timeout: 15_000 });
  await expect(page.locator("header")).toContainText(EMAIL);
});

test("the token is an httpOnly cookie on /platform, Strict, invisible to page scripts", async () => {
  const cookies = await page.context().cookies(`${WEB}/platform`);
  const at = cookies.find((c) => c.name === "fss_platform_at");
  expect(at).toMatchObject({ httpOnly: true, path: "/platform", sameSite: "Strict" });
  expect(cookies.find((c) => c.name === "fss_at" || c.name === "fss_rt")).toBeUndefined();
  expect(await page.evaluate(() => document.cookie)).not.toContain("fss_platform");
  expect(await page.evaluate(() => JSON.stringify(Object.entries(localStorage)))).not.toMatch(/eyJ/);
});

test("overview shows school totals and flags; no horizontal scroll at 360", async () => {
  await page.goto(`${WEB}/platform`);
  await expect(page.getByRole("link", { name: /Schools/ }).filter({ hasText: /\d+ schools/ })).toBeVisible();
  await expect(page.getByText(/\d+ flags/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
});

test("create a plan", async () => {
  await page.goto(`${WEB}/platform/plans`);
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Create plan" }) });
  await form.getByRole("button", { name: "Create plan" }).click();
  await expect(page.getByText("Use 2 to 40 small letters")).toBeVisible();
  await form.getByLabel("Plan code").fill(PLAN_KEY);
  await form.getByLabel("Plan name").fill(`UI plan ${RUN}`);
  await form.getByLabel("Student limit").fill("250");
  await form.getByLabel("Students").check();
  await form.getByLabel("Attendance").check();
  await form.getByRole("button", { name: "Create plan" }).click();
  await expect(page.getByRole("heading", { name: `UI plan ${RUN}` })).toBeVisible();
});

test("create a school: validation, then the temporary password is shown once", async () => {
  await page.goto(`${WEB}/platform/schools/new`);
  await page.getByRole("button", { name: "Create school" }).click();
  await expect(page.getByText("Enter a name")).toBeVisible();
  await expect(page.getByText("Use small letters, numbers and single dashes")).toBeVisible();

  await page.getByLabel("School name").fill(NAME);
  await page.getByLabel("Short code (slug)").fill("Bad Slug");
  await page.getByRole("button", { name: "Create school" }).click();
  await expect(page.getByText("Use small letters, numbers and single dashes")).toBeVisible();

  await page.getByLabel("Short code (slug)").fill("admin"); // reserved: the API refuses
  await page.getByRole("button", { name: "Create school" }).click();
  await expect(alert()).toContainText("reserved");

  await page.getByLabel("Short code (slug)").fill(SLUG);
  await page.getByLabel("Plan", { exact: true }).selectOption({ label: `UI plan ${RUN}` });
  await page.getByRole("button", { name: "Create school" }).click();
  await expect(page.getByRole("heading", { name: `${NAME} is ready` })).toBeVisible({ timeout: 15_000 });
  temporaryPassword = (await page.getByTestId("temp-password").textContent()) ?? "";
  expect(temporaryPassword.length).toBeGreaterThanOrEqual(12);
  await expect(page.getByRole("button", { name: "Copy temporary password" })).toBeVisible();
  schoolUrl = new URL(await page.getByRole("link", { name: "Open school" }).evaluate((a) => (a as HTMLAnchorElement).href)).pathname;

  // the password is gone once the page is left
  await page.goto(`${WEB}${schoolUrl}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(NAME);
  await expect(page.getByText(temporaryPassword)).toHaveCount(0);

  // the duplicate slug is refused with a readable message
  await page.goto(`${WEB}/platform/schools/new`);
  await page.getByLabel("School name").fill(NAME);
  await page.getByLabel("Short code (slug)").fill(SLUG);
  await page.getByRole("button", { name: "Create school" }).click();
  await expect(alert()).toContainText("already in use");
});

test("the new school can sign in with the temporary password (must change it)", async ({ request }) => {
  const res = await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": SLUG }, data: { username: "admin", password: temporaryPassword } });
  expect(res.status()).toBe(200);
  expect((await res.json()).must_change_password).toBe(true);
});

test("schools list: search, status filter, link to detail", async () => {
  await page.goto(`${WEB}/platform/schools`);
  await page.getByLabel("Search schools").fill(SLUG);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/q=/);
  await expect(page.getByText("1 schools")).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(NAME) })).toBeVisible();
  await page.getByLabel("Status").selectOption("suspended");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("No school matches these filters.")).toBeVisible();
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page).toHaveURL(`${WEB}/platform/schools`);
  await page.getByLabel("Search schools").fill(SLUG);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("1 schools")).toBeVisible();
  await page.getByRole("link", { name: new RegExp(NAME) }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(NAME);
  await expect(page.getByText(`UI plan ${RUN} plan since`)).toBeVisible();
  await expect(page.getByTestId("fee-check")).toHaveText("Fees off");
});

test("school detail: module switch and branding persist", async () => {
  await page.goto(`${WEB}${schoolUrl}`);
  const fees = page.getByRole("switch", { name: "Fees" });
  await expect(fees).toHaveAttribute("aria-checked", "false");
  await saved(() => fees.click());
  await expect(fees).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await expect(page.getByRole("switch", { name: "Fees" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("switch", { name: "Students" })).toHaveAttribute("aria-checked", "true"); // from the plan
  // Fees on and no run yet: never shown as OK.
  await expect(page.getByTestId("fee-check")).toContainText("Not checked yet");
  await expect(page.getByTestId("fee-check")).toContainText("No check has finished yet.");

  await page.getByLabel("Main colour").fill("blue");
  await page.getByRole("button", { name: "Save branding" }).click();
  await expect(page.getByText("Use a colour like #1d4ed8.")).toBeVisible();
  await page.getByLabel("Main colour").fill("#0f766e");
  await page.getByRole("button", { name: "Save branding" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  const tenant = await (await page.request.get(`${API}/api/v1/tenant`, { headers: { "X-Tenant": SLUG } })).json();
  expect(tenant.primary_color).toBe("#0f766e");
  expect(tenant.modules).toContain("fees");
});

test("feature flag: create, pilot with this school, general", async () => {
  await page.goto(`${WEB}/platform/feature-flags`);
  await page.getByLabel("Key").fill("Bad Key");
  await page.getByRole("button", { name: "Create flag" }).click();
  await expect(page.getByText("Use small letters, numbers and _")).toBeVisible();
  await page.getByLabel("Key").fill(FLAG);
  await page.getByLabel("What it does").fill("UI test flag");
  await page.getByRole("button", { name: "Create flag" }).click();
  const card = page.getByRole("listitem").filter({ hasText: FLAG });
  await expect(card).toContainText("Off for all schools.");

  await saved(() => card.getByLabel("Stage").selectOption("pilot"));
  await expect(card).toContainText("Pick at least one pilot school");
  await saved(() => card.getByRole("button", { name: NAME }).click());
  await expect(card).toContainText("On for pilot schools only (1).");

  await page.reload();
  const again = page.getByRole("listitem").filter({ hasText: FLAG });
  await expect(again.getByLabel("Stage")).toHaveValue("pilot");
  await expect(again.getByRole("button", { name: NAME })).toHaveAttribute("aria-pressed", "true");

  await saved(() => again.getByLabel("Stage").selectOption("general"));
  await expect(again).toContainText("On for all schools.");
  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: FLAG }).getByLabel("Stage")).toHaveValue("general");
});

test("suspend needs a reason, blocks the school, reactivate brings it back", async ({ request }) => {
  const tenantStatus = async () => (await request.get(`${API}/api/v1/tenant`, { headers: { "X-Tenant": SLUG } })).status();
  await page.goto(`${WEB}${schoolUrl}`);
  await page.getByRole("button", { name: "Suspend school" }).click();
  await expect(page.getByText("Write a reason")).toBeVisible();
  expect(await tenantStatus()).toBe(200);

  await page.getByLabel("Reason").fill("UI test: unpaid fees");
  await page.getByRole("button", { name: "Suspend school" }).click();
  await expect(page.getByText("Suspended: staff and parents cannot sign in")).toBeVisible();
  expect(await tenantStatus()).toBe(403);

  await page.getByLabel("Reason").fill("UI test: paid");
  await page.getByRole("button", { name: "Reactivate school" }).click();
  await expect(page.getByText("Suspended: staff and parents cannot sign in")).toHaveCount(0);
  expect(await tenantStatus()).toBe(200);
});

test("audit log lists these actions, filterable by school", async () => {
  await page.goto(`${WEB}/platform/audit`);
  const rows = page.locator("main li");
  await expect(rows.getByText("school.create").first()).toBeVisible();
  await page.locator(`select[name="school"]`).selectOption({ label: NAME });
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(rows.getByText("school.suspend")).toBeVisible();
  await expect(rows.getByText("UI test: unpaid fees")).toBeVisible();
  await expect(rows.getByText("school.reactivate")).toBeVisible();
  await expect(rows.getByText(temporaryPassword)).toHaveCount(0);
  await page.locator(`select[name="action"]`).selectOption("school.suspend");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(rows.getByText("school.reactivate")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
});

test("no horizontal scroll at 360 on the other console pages", async () => {
  for (const path of ["/platform/schools", "/platform/schools/new", "/platform/plans", "/platform/feature-flags", schoolUrl]) {
    await page.goto(`${WEB}${path}`);
    await expect(page.locator("header")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), path).toBe(false);
  }
});

test("sign out ends the session; an unknown school id is a 404", async () => {
  await page.goto(`${WEB}/platform/schools/00000000-0000-4000-8000-000000000000`);
  await expect(page.getByText("Page not found")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/platform\/login/);
  await page.goto(`${WEB}/platform/schools`);
  await expect(page).toHaveURL(/\/platform\/login/);
});

test("platform API down: the console shows a clear error, not a blank page", async () => {
  test.skip(!process.env.PLATFORM_DOWN, "set PLATFORM_DOWN=1 with the platform service stopped");
  await page.goto(`${WEB}/platform/login`);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(alert()).toContainText("not reachable");
});
