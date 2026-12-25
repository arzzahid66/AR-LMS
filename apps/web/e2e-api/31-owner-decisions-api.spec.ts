import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Owner decisions of 2026-12-25 (RULES R11): the students cap warns and never blocks, discount reasons only
// for those who ask or decide, the staff report's absent/late filter. Writes in city-grammar; the school's
// students limit is put back at the end. Needs the platform API (PLATFORM_URL) on the same database.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const VIEWER = `e2e-own-${RUN}`;
const VIEWER_PW = "Owner-dec-pass-77!";
const PLAN_TEXT = /Your plan covers \d/;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial", timeout: 120_000 });

let admin = "";
let schoolId = "";
let branch = "";
let headers: Record<string, string>;
let limitsBefore: Record<string, unknown> = {};
let feesWereOff = false;

async function call(request: APIRequestContext, method: string, path: string, data?: unknown, token = admin) {
  const h: Record<string, string> = { "X-Tenant": S };
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await request.fetch(`${API}/api/v1${path}`, { method, headers: h, data });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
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

async function platformSignIn(request: APIRequestContext) {
  let token = "";
  for (let attempt = 0; attempt < 3 && !token; attempt++) {
    const step = await request.post(`${PLAT}/platform/v1/auth/login`, { data: { email: "super@fss.localhost", password: "fss-dev-super-2026" } });
    expect(step.status()).toBe(200);
    const res = await request.post(`${PLAT}/platform/v1/auth/totp`, { data: { challenge_token: (await step.json()).challenge_token, code: totp() } });
    if (res.ok()) token = (await res.json()).access_token;
    else await new Promise((done) => setTimeout(done, 31_000 - (Date.now() % 30_000))); // code already used
  }
  expect(token, "platform sign-in").not.toBe("");
  return { Authorization: `Bearer ${token}` };
}

const setModule = async (request: APIRequestContext, key: string, enabled: boolean, limits?: Record<string, unknown>) => {
  const res = await request.put(`${PLAT}/platform/v1/schools/${schoolId}/modules/${key}`, { headers, data: { enabled, limits } });
  expect(res.status(), `set ${key}`).toBe(200);
};

async function setLimits(request: APIRequestContext, limits: Record<string, unknown>) {
  await setModule(request, "students", true, limits);
}

const n = (count: number) => count.toLocaleString("en-PK"); // the screen groups thousands
const activeStudents = async (request: APIRequestContext) => (await call(request, "GET", "/students/plan-usage")).active_students as number;

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(150_000);
  const request = await playwright.request.newContext();
  admin = (await call(request, "POST", "/auth/login", { username: "admin", password: PW }, "")).access_token;
  headers = await platformSignIn(request);
  const schools = await (await request.get(`${PLAT}/platform/v1/schools?q=${S}`, { headers })).json();
  schoolId = schools.items.find((s: { slug: string }) => s.slug === S).id;
  const detail = await (await request.get(`${PLAT}/platform/v1/schools/${schoolId}`, { headers })).json();
  limitsBefore = detail.modules.find((m: { module_key: string }) => m.module_key === "students").limits;
  feesWereOff = !detail.modules.find((m: { module_key: string }) => m.module_key === "fees").enabled;
  if (feesWereOff) await setModule(request, "fees", true);
  branch = (await call(request, "POST", "/branches", { name: `Own ${RUN}` })).id;

  const role = (await call(request, "POST", "/roles", { key: `fv_${RUN}`, name: `Fee viewer ${RUN}`, permissions: ["fees.view", "students.view"] })).id;
  const user = await call(request, "POST", "/users", { username: VIEWER, temporary_password: "Temp-own-pass-12345" });
  await call(request, "POST", `/users/${user.id}/roles`, { role_id: role, branch_id: null });
  const first = (await call(request, "POST", "/auth/login", { username: VIEWER, password: "Temp-own-pass-12345" }, "")).access_token;
  await call(request, "POST", "/auth/change-password", { current_password: "Temp-own-pass-12345", new_password: VIEWER_PW }, first);
  await request.dispose();
});

test.afterAll(async ({ playwright }) => {
  const request = await playwright.request.newContext();
  if (schoolId) await setLimits(request, limitsBefore);
  if (feesWereOff) await setModule(request, "fees", false);
  await request.dispose();
});

async function signIn(page: Page, username = "admin", password = PW) {
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

const noHScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const main = (page: Page) => page.locator("main");
const notice = (page: Page) => page.getByTestId("plan-notice");

test("students cap: the import warns before passing it, then the list and form say so; nothing is blocked", async ({ page, request }) => {
  const klass = (await call(request, "POST", "/students/classes", { name: `Cap ${RUN}`, level_order: 1, branch_id: branch })).id;
  await call(request, "POST", "/students/sections", { name: "A", class_id: klass });
  // One place left, so there is at least one student to count.
  await call(request, "POST", "/students", { first_name: "Capfirst", last_name: RUN, branch_id: branch, guardians: [{ first_name: "Guardian", relation: "father" }] });
  const cap = (await activeStudents(request)) + 1;
  await setLimits(request, { students_cap: cap });

  await signIn(page);
  await page.goto("/admin/students");
  await expect(page.getByRole("heading", { name: "Students", exact: true })).toBeVisible();
  await expect(notice(page)).toHaveCount(0);

  await page.goto("/admin/students/import");
  await page.getByLabel("Branch").selectOption({ label: `Own ${RUN}` });
  const header = "admission_no,first_name,last_name,gender,date_of_birth,admitted_on,class,section,roll_no,guardian_name,relation,phone,cnic,family_no,address";
  const line = (first: string) => `,${first},${RUN},female,2015-03-25,,Cap ${RUN},A,,Imran Malik,father,,,,`;
  await page.getByLabel("CSV file").setInputFiles({ name: "cap.csv", mimeType: "text/csv", buffer: Buffer.from(`${header}\r\n${line("Capone")}\r\n${line("Captwo")}\r\n`) });
  await page.getByRole("button", { name: "Upload and check" }).click();
  await expect(notice(page)).toContainText(`Your plan covers ${n(cap)} students. After this import you would have ${n(cap + 1)}.`, { timeout: 20_000 });
  expect(await noHScroll(page)).toBe(true);
  await page.getByRole("button", { name: "Import students: 2" }).click();
  await page.getByRole("button", { name: "Yes, import now (2)" }).click();
  await expect(page.getByRole("heading", { name: "Students imported: 2" })).toBeVisible({ timeout: 30_000 });

  await page.goto("/admin/students");
  await expect(notice(page)).toContainText(`Your plan covers ${n(cap)} students, you have ${n(cap + 1)}. You can keep adding; please contact us.`);
  expect(await noHScroll(page)).toBe(true);

  await page.goto("/admin/students/new");
  await expect(notice(page)).toContainText(PLAN_TEXT);
  await page.getByLabel("First name").fill("Capthree");
  await page.getByLabel("Last name").fill(RUN);
  await page.getByLabel("Guardian name", { exact: true }).fill("Imran Malik");
  // The form has no section picked, so the student goes in the main branch.
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: `Capthree ${RUN}` })).toBeVisible({ timeout: 15_000 });
  expect(await activeStudents(request)).toBe(cap + 2);

  // Without `students.manage` there is no notice.
  await page.context().clearCookies();
  await signIn(page, VIEWER, VIEWER_PW);
  await page.goto("/admin/students");
  await expect(page.getByRole("heading", { name: "Students", exact: true })).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

test("a discount's reason shows only to those who ask or decide", async ({ page, request }) => {
  const student = (await call(request, "POST", "/students", { first_name: "Disc", last_name: RUN, branch_id: branch, guardians: [{ first_name: "Guardian", relation: "father" }] })).id;
  const head = (await call(request, "POST", "/fees/heads", { name: `Own tuition ${RUN}`, frequency: "monthly" })).id;
  const month = (await call(request, "GET", "/fees/collections/today")).date.slice(0, 7);
  await call(request, "POST", "/fees/discounts", { student_id: student, fee_head_id: head, type: "waiver", first_period: month, last_period: month, reason: `Orphan ${RUN}` });

  await signIn(page);
  await page.goto(`/admin/fees/students/${student}`);
  await expect(main(page).getByText(`Reason: Orphan ${RUN}`)).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, VIEWER, VIEWER_PW);
  for (const path of [`/admin/fees/students/${student}`, `/admin/fees/discounts?student=${student}`]) {
    await page.goto(path);
    const card = page.getByRole("article").filter({ hasText: `Own tuition ${RUN}` });
    await expect(card, path).toBeVisible();
    await expect(card, path).not.toContainText("Reason");
    await expect(page.getByText(`Orphan ${RUN}`), path).toHaveCount(0);
  }
  expect(await noHScroll(page)).toBe(true);
});

test("staff report: only absent or late, on a phone and on a desktop, kept in the CSV", async ({ page, request }) => {
  const [gone, here] = [`Gone ${RUN}`, `Here ${RUN}`];
  const ids: Record<string, string> = {};
  for (const name of [gone, here]) ids[name] = (await call(request, "POST", "/students/staff", { name, branch_id: branch })).id;
  const { today } = await call(request, "GET", `/attendance/staff/sheet?branch_id=${branch}`);
  const month = today.slice(0, 7);
  const url = `/admin/attendance/staff/report?branch_id=${branch}&month=${month}`;

  await signIn(page);
  // Nothing marked yet: the filter's own empty state, with a way back.
  await page.goto(`${url}&only_absent_late=true`);
  await expect(main(page).getByText(/No one was absent or late in/)).toBeVisible();
  await page.getByRole("link", { name: "Show everyone" }).click();
  await expect(page.getByTestId("staff-report-row")).toHaveCount(2);

  await call(request, "PUT", "/attendance/staff/sheet", { branch_id: branch, date: today, records: [{ staff_id: ids[gone], status: "A" }, { staff_id: ids[here], status: "P" }] });
  await page.goto(url);
  await page.getByLabel("Only absent or late").check();
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page).toHaveURL(/only_absent_late=true/);
  await expect(page.getByTestId("staff-report-row")).toHaveCount(1);
  await expect(page.getByTestId("staff-report-row")).toContainText(gone);
  await expect(page.getByRole("table")).toBeHidden();
  expect(await noHScroll(page)).toBe(true);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download CSV" }).click()]);
  const csv = await readFile(await download.path(), "utf8");
  expect(csv).toContain(gone);
  expect(csv).not.toContain(here);

  // Month change keeps the filter.
  const before = new Date(`${month}-15T00:00:00Z`);
  before.setUTCMonth(before.getUTCMonth() - 1);
  await page.getByLabel("Month").fill(before.toISOString().slice(0, 7));
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page).toHaveURL(new RegExp(`month=${before.toISOString().slice(0, 7)}.*only_absent_late=true`));
  await expect(page.getByLabel("Only absent or late")).toBeChecked();

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${url}&only_absent_late=true`);
  const table = page.getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(2); // the heading and the absent person
  await expect(page.getByTestId("staff-report-row")).toBeHidden();
  expect(await noHScroll(page)).toBe(true);
  await table.getByRole("link", { name: gone }).click();
  await page.getByRole("link", { name: "Back to the monthly report" }).click();
  await expect(page.getByLabel("Only absent or late")).toBeChecked();
});

test("the Super Admin console shows the count, the cap and who is over it", async ({ page, request }) => {
  test.setTimeout(150_000);
  const active = await activeStudents(request);
  await setLimits(request, { students_cap: active - 1 });
  const web = `http://platform.localhost:${process.env.PORT ?? 3200}`;
  await page.goto(`${web}/platform/login`);
  await page.getByLabel("Email").fill("super@fss.localhost");
  await page.getByLabel("Password", { exact: true }).fill("fss-dev-super-2026");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(async () => {
    await page.getByLabel("6-digit code").fill(totp()); // each code works once: wait for the next if it was used
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/platform(\/schools)?$/, { timeout: 5_000 });
  }).toPass({ timeout: 70_000, intervals: [10_000] });

  const expected = `${active.toLocaleString("en-PK")} of ${(active - 1).toLocaleString("en-PK")}`;
  await page.goto(`${web}/platform/schools?q=${S}`);
  const card = main(page).getByRole("listitem").filter({ hasText: S });
  await expect(card).toContainText(expected);
  await expect(card).toContainText("Over the cap");
  expect(await noHScroll(page)).toBe(true);
  await page.goto(`${web}/platform/schools/${schoolId}`);
  await expect(main(page).getByText(expected)).toBeVisible();
  await expect(main(page).getByText("Over the cap")).toBeVisible();
  expect(await noHScroll(page)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${web}/platform/schools?q=${S}`);
  await expect(page.getByRole("table").getByRole("row").filter({ hasText: S })).toContainText(expected);
});
