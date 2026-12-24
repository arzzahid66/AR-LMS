import { createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

// QA: the owner's whole Super Admin story in one run (m1-platform-ui). Platform login (2 steps) -> two plans -> create school
// (temp password once) -> the school's admin signs in and must change it -> plan switch changes modules -> flag pilot for that
// school only -> suspend refuses school sign-in -> reactivate -> audit log shows each step. Uses the seed super admin; creates
// a school/plans/flag per run (no delete API: clean up with SQL, see the handoff).

const WEB = `http://platform.localhost:${process.env.PORT ?? 3200}`;
const SCHOOL_WEB = `http://localhost:${process.env.PORT ?? 3200}`;
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const EMAIL = "super@fss.localhost";
const PASSWORD = "fss-dev-super-2026"; // seed fixture
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"; // seed fixture
const RUN = Date.now().toString(36);
const SLUG = `qa-${RUN}`;
const NAME = `QA Flow School ${RUN}`;
const PLAN_A = `qa_a_${RUN}`;
const PLAN_B = `qa_b_${RUN}`;
const FLAG = `qa_flag_${RUN}`;
const NEW_PASSWORD = "Garden-path-2027-qa";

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

let page: Page;
let school: Page;
let temp = "";
let schoolUrl = "";
const saved = (action: () => Promise<unknown>) =>
  Promise.all([page.waitForResponse((r) => r.request().method() === "POST" && r.ok()), action()]);
const tenant = async (request: import("@playwright/test").APIRequestContext, slug: string) =>
  (await request.get(`${API}/api/v1/tenant`, { headers: { "X-Tenant": slug } }));

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ viewport: { width: 360, height: 800 } })).newPage();
  school = await (await browser.newContext({ viewport: { width: 360, height: 800 } })).newPage();
});
test.afterAll(async () => {
  await page.context().close();
  await school.context().close();
});

test("platform login: password, then 6-digit code", async () => {
  await page.goto(`${WEB}/platform/login`);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("6-digit code")).toBeVisible();
  await page.waitForTimeout(30000 - (Date.now() % 30000) + 500); // a fresh 30 s step: earlier specs used the current one
  await page.getByLabel("6-digit code").fill(code(Math.floor(Date.now() / 30000)));
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${WEB}/platform`, { timeout: 15_000 });
});

test("two plans: A (students) and B (students, fees, attendance)", async () => {
  for (const [key, mods] of [[PLAN_A, ["Students"]], [PLAN_B, ["Students", "Fees", "Attendance"]]] as const) {
    await page.goto(`${WEB}/platform/plans`);
    const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Create plan" }) });
    await form.getByLabel("Plan code").fill(key);
    await form.getByLabel("Plan name").fill(`Plan ${key}`);
    await form.getByLabel("Student limit").fill("100");
    for (const m of mods) await form.getByLabel(m, { exact: true }).check();
    await form.getByRole("button", { name: "Create plan" }).click();
    await expect(page.getByRole("heading", { name: `Plan ${key}` })).toBeVisible();
  }
});

test("create school on plan A: temporary password shown once", async ({ request }) => {
  await page.goto(`${WEB}/platform/schools/new`);
  await page.getByLabel("School name").fill(NAME);
  await page.getByLabel("Short code (slug)").fill(SLUG);
  await page.getByLabel("Plan", { exact: true }).selectOption({ label: `Plan ${PLAN_A}` });
  await page.getByRole("button", { name: "Create school" }).click();
  await expect(page.getByRole("heading", { name: `${NAME} is ready` })).toBeVisible({ timeout: 15_000 });
  temp = ((await page.getByTestId("temp-password").textContent()) ?? "").trim();
  expect(temp.length).toBeGreaterThanOrEqual(12);
  schoolUrl = new URL(await page.getByRole("link", { name: "Open school" }).evaluate((a) => (a as HTMLAnchorElement).href)).pathname;
  const t = await (await tenant(request, SLUG)).json();
  expect(t.modules).toEqual(["students"]);
});

test("the school's admin signs in on the school portal and must change the temporary password", async ({ request }) => {
  await school.goto(`${SCHOOL_WEB}/login?school=${SLUG}`);
  await school.getByLabel("Username").fill("admin");
  await school.getByLabel("Password", { exact: true }).fill(temp);
  await school.getByRole("button", { name: "Sign in" }).click();
  await expect(school).toHaveURL(/\/change-password$/);
  await school.goto(`${SCHOOL_WEB}/home`);
  await expect(school).toHaveURL(/\/change-password$/); // blocked until changed
  await school.getByLabel("Current password").fill(temp);
  await school.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await school.getByLabel("Repeat new password").fill(NEW_PASSWORD);
  await school.getByRole("button", { name: "Save new password" }).click();
  await expect(school).not.toHaveURL(/change-password|login/, { timeout: 15_000 });
  const old = await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": SLUG }, data: { username: "admin", password: temp } });
  expect(old.status()).toBe(401);
});

test("switch to plan B turns on its modules; a module switch overrides", async ({ request }) => {
  await page.goto(`${WEB}${schoolUrl}`);
  await page.getByLabel("Plan", { exact: true }).selectOption({ label: `Plan ${PLAN_B}` });
  await saved(() => page.getByRole("button", { name: "Set plan" }).click());
  await expect.poll(async () => ((await (await tenant(request, SLUG)).json()).modules as string[]).sort()).toEqual(["attendance", "fees", "students"]);
  await expect(page.getByLabel("Plan", { exact: true }).locator("option:checked")).toHaveText(`Plan ${PLAN_B}`); // not back to plan A
  await page.reload();
  const fees = page.getByRole("switch", { name: "Fees" });
  await expect(fees).toHaveAttribute("aria-checked", "true");
  await saved(() => fees.click());
  await expect.poll(async () => ((await (await tenant(request, SLUG)).json()).modules as string[]).sort()).toEqual(["attendance", "students"]);
});

test("flag: pilot for this school only", async ({ request }) => {
  await page.goto(`${WEB}/platform/feature-flags`);
  await page.getByLabel("Key").fill(FLAG);
  await page.getByLabel("What it does").fill("QA flow flag");
  await page.getByRole("button", { name: "Create flag" }).click();
  const card = page.getByRole("listitem").filter({ hasText: FLAG });
  await expect(card).toContainText("Off for all schools.");
  await saved(() => card.getByLabel("Stage").selectOption("pilot"));
  await saved(() => card.getByRole("button", { name: NAME }).click());
  await expect(card).toContainText("On for pilot schools only (1).");
  expect((await (await tenant(request, SLUG)).json()).feature_flags).toContain(FLAG);
  for (const other of ["al-noor", "city-grammar"]) expect((await (await tenant(request, other)).json()).feature_flags).not.toContain(FLAG);
});

test("suspend: school sign-in refused (API and UI); reactivate: works again", async ({ request }) => {
  const apiLogin = async () => (await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": SLUG }, data: { username: "admin", password: NEW_PASSWORD } })).status();
  expect(await apiLogin()).toBe(200);
  await page.goto(`${WEB}${schoolUrl}`);
  await page.getByLabel("Reason").fill("QA flow: unpaid");
  await page.getByRole("button", { name: "Suspend school" }).click();
  await expect(page.getByText("Suspended: staff and parents cannot sign in")).toBeVisible();
  expect(await apiLogin()).toBe(403);
  const fresh = await (await school.context().browser()!.newContext()).newPage();
  await fresh.goto(`${SCHOOL_WEB}/login?school=${SLUG}`);
  await expect(fresh.getByLabel("Username")).toHaveCount(0); // no sign-in form for a suspended school
  console.log("SUSPENDED SCHOOL LOGIN PAGE: " + ((await fresh.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 200)));
  await fresh.context().close();
  await page.getByLabel("Reason").fill("QA flow: paid");
  await page.getByRole("button", { name: "Reactivate school" }).click();
  await expect(page.getByText("Suspended: staff and parents cannot sign in")).toHaveCount(0);
  expect(await apiLogin()).toBe(200);
});

test("audit log shows each action for this school", async () => {
  await page.goto(`${WEB}/platform/audit`);
  await page.locator(`select[name="school"]`).selectOption({ label: NAME });
  await page.getByRole("button", { name: "Apply" }).click();
  const rows = page.locator("main li");
  await expect(rows.getByText("school.suspend")).toBeVisible();
  const text = (await rows.allTextContents()).join("\n");
  console.log("AUDIT ACTIONS FOR SCHOOL: " + [...new Set(text.match(/\b[a-z_]+\.[a-z_]+\b/g) ?? [])].filter((x) => !x.includes("localhost")).join(", "));
  for (const a of ["school.create", "school.suspend", "school.reactivate"]) expect(text).toContain(a);
  expect(text).toContain("QA flow: unpaid");
  expect(text).not.toContain(temp);
  expect(text).not.toContain(NEW_PASSWORD);
  await page.goto(`${WEB}/platform/audit`);
  await expect(page.locator("main li").first()).toBeVisible();
  const all = (await page.locator("main li").allTextContents()).join("\n");
  console.log("ALL ACTIONS (first page): " + [...new Set(all.match(/\b[a-z_]+\.[a-z_]+\b/g) ?? [])].filter((x) => !x.includes("localhost")).join(", "));
  expect(all).toContain(FLAG);
});

test("platform host: / goes to /platform; /platform on a school host is 404", async ({ request }) => {
  const r = await request.get(`http://127.0.0.1:${process.env.PORT ?? 3200}/`, { headers: { Host: `platform.localhost:${process.env.PORT ?? 3200}` }, maxRedirects: 0 });
  expect(r.status()).toBe(307);
  expect(r.headers()["location"]).toMatch(/\/platform$/);
  expect((await request.get(`${SCHOOL_WEB}/platform`)).status()).toBe(404);
});
