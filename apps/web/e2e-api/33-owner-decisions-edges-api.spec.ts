import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

// QA edges for RULES R11 (cap none / zero / exact, console toggle, parallel changes, discount reason by
// branch, staff report widths, two schools at once). Writes in both seed schools: throwaway database only.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const A = "city-grammar";
const B = "al-noor";
const RUN = Date.now().toString(36);
const NEW_PW = "Edge-qa-pass-77!";
const WEB_PLAT = `http://platform.localhost:${process.env.PORT ?? 3200}`;

test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let su: Record<string, string>;
const token: Record<string, string> = {};
const schoolId: Record<string, string> = {};
const limitsBefore: Record<string, Record<string, unknown>> = {};
const feesBefore: Record<string, boolean> = {};

async function call(school: string, method: string, path: string, data?: unknown, bearer = token[school]) {
  const res = await api.fetch(`${API}/api/v1${path}`, { method, headers: { "X-Tenant": school, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, data });
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}

function totp(): string {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [..."JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"].map((c) => abc.indexOf(c).toString(2).padStart(5, "0")).join(""); // seed fixture
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))).update(msg).digest();
  return String((h.readUInt32BE(h[h.length - 1]! & 0xf) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const plat = async (method: string, path: string, data?: unknown) => {
  const res = await api.fetch(`${PLAT}/platform/v1${path}`, { method, headers: su, data, maxRetries: 2 }); // a kept-alive socket the API has just closed
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
};
type Module = { module_key: string; enabled: boolean; limits: Record<string, unknown> };
const moduleOf = async (school: string, key: string) => ((await plat("GET", `/schools/${schoolId[school]}`)).modules as Module[]).find((m) => m.module_key === key)!;
const setModule = (school: string, key: string, enabled: boolean, limits?: Record<string, unknown>) => plat("PUT", `/schools/${schoolId[school]}/modules/${key}`, { enabled, limits });
const setCap = (school: string, cap: number | null) => setModule(school, "students", true, cap === null ? {} : { students_cap: cap });
const usage = (school: string) => call(school, "GET", "/students/plan-usage");
const admit = (school: string, first: string, branch_id: string) => call(school, "POST", "/students", { first_name: first, last_name: RUN, branch_id, guardians: [{ first_name: "Guardian", relation: "father" }] });
const mainBranch = async (school: string) => ((await call(school, "GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;

async function userWith(school: string, username: string, roles: { permissions: string[]; branch_id: string | null }[]) {
  const user = await call(school, "POST", "/users", { username, temporary_password: "Temp-edge-pass-12345" });
  let n = 0;
  for (const r of roles) {
    const role = await call(school, "POST", "/roles", { key: `${username.replace(/-/g, "_")}_${n}`, name: `${username} ${n++}`, permissions: r.permissions });
    await call(school, "POST", `/users/${user.id}/roles`, { role_id: role.id, branch_id: r.branch_id });
  }
  const first = (await call(school, "POST", "/auth/login", { username, password: "Temp-edge-pass-12345" }, "")).access_token;
  await call(school, "POST", "/auth/change-password", { current_password: "Temp-edge-pass-12345", new_password: NEW_PW }, first);
  return (await call(school, "POST", "/auth/login", { username, password: NEW_PW }, "")).access_token as string;
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  for (const s of [A, B]) token[s] = (await call(s, "POST", "/auth/login", { username: "admin", password: PW }, "")).access_token;
  for (let attempt = 0; attempt < 3 && !su; attempt++) {
    const step = await (await api.post(`${PLAT}/platform/v1/auth/login`, { data: { email: "super@fss.localhost", password: "fss-dev-super-2026" } })).json();
    const res = await api.post(`${PLAT}/platform/v1/auth/totp`, { data: { challenge_token: step.challenge_token, code: totp() } });
    if (res.ok()) su = { Authorization: `Bearer ${(await res.json()).access_token}` };
    else await new Promise((done) => setTimeout(done, 31_000 - (Date.now() % 30_000))); // code already used
  }
  for (const s of [A, B]) {
    schoolId[s] = (await plat("GET", `/schools?q=${s}`)).items.find((x: { slug: string }) => x.slug === s).id;
    limitsBefore[s] = (await moduleOf(s, "students")).limits;
    feesBefore[s] = (await moduleOf(s, "fees")).enabled;
    await setModule(s, "fees", true);
  }
});

test.afterAll(async () => {
  for (const s of [A, B]) {
    if (schoolId[s]) {
      await setModule(s, "students", true, limitsBefore[s]);
      await setModule(s, "fees", feesBefore[s]!);
    }
  }
  await api.dispose();
});

async function signIn(page: Page, school: string, username = "admin", password = PW) {
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/, { timeout: 30_000 });
}
const noHScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const notice = (page: Page) => page.getByTestId("plan-notice");

async function superPage(browser: Browser) {
  const page = await (await browser.newContext({ viewport: { width: 360, height: 800 } })).newPage();
  await page.goto(`${WEB_PLAT}/platform/login`);
  await page.getByLabel("Email").fill("super@fss.localhost");
  await page.getByLabel("Password", { exact: true }).fill("fss-dev-super-2026");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(async () => {
    await page.getByLabel("6-digit code").fill(totp());
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/platform(\/schools)?$/, { timeout: 5_000 });
  }).toPass({ timeout: 90_000, intervals: [10_000] });
  return page;
}

test("cap none, not reached, exactly reached, zero: warns only when reached, never blocks", async ({ page }) => {
  const branch = await mainBranch(A);
  await admit(A, "Edgefirst", branch);
  const n = (await usage(A)).active_students as number;
  const row = async () => (await plat("GET", `/schools?q=${A}`)).items.find((s: { slug: string }) => s.slug === A);
  for (const [cap, reached, over] of [[null, false, false], [n + 1, false, false], [n, true, false], [n - 1, true, true], [0, true, true]] as const) {
    await setCap(A, cap);
    expect(await usage(A), `cap ${cap}`).toEqual({ cap, active_students: n, reached });
    expect(await row(), `cap ${cap}`).toMatchObject({ students_count: n, students_cap: cap, over_cap: over });
  }
  await signIn(page, A);
  for (const [cap, shown] of [[null, false], [n + 1, false], [n, true], [0, true]] as const) {
    await setCap(A, cap);
    await page.goto("/admin/students");
    await expect(page.getByRole("heading", { name: "Students", exact: true })).toBeVisible();
    await expect(notice(page), `cap ${cap}`).toHaveCount(shown ? 1 : 0);
    if (shown) await expect(notice(page)).toContainText(`Your plan covers ${cap!.toLocaleString("en-PK")} students`);
  }
  // Cap zero: admission through the form still works.
  await page.goto("/admin/students/new");
  await page.getByLabel("First name").fill("Zerocap");
  await page.getByLabel("Last name").fill(RUN);
  await page.getByLabel("Guardian name", { exact: true }).fill("Imran Malik");
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: `Zerocap ${RUN}` })).toBeVisible({ timeout: 15_000 });
});

test("import: landing exactly on the cap does not warn, one over does, and both import", async () => {
  const branch = await mainBranch(A);
  const session = ((await call(A, "GET", "/academic-sessions")) as { id: string; is_current: boolean }[]).find((s) => s.is_current)!.id;
  const klass = (await call(A, "POST", "/students/classes", { name: `Edge ${RUN}`, level_order: 1, branch_id: branch })).id;
  await call(A, "POST", "/students/sections", { name: "A", class_id: klass });
  const n = (await usage(A)).active_students as number;
  await setCap(A, n + 2);
  const header = "admission_no,first_name,last_name,gender,date_of_birth,admitted_on,class,section,roll_no,guardian_name,relation,phone,cnic,family_no,address";
  const upload = async (names: string[]) => {
    const res = await api.post(`${API}/api/v1/students/imports?branch_id=${branch}&session_id=${session}`, {
      headers: { "X-Tenant": A, Authorization: `Bearer ${token[A]}`, "Content-Type": "text/csv" },
      data: Buffer.from(`${header}\r\n${names.map((f) => `,${f},${RUN},female,2015-03-25,,Edge ${RUN},A,,Imran Malik,father,,,,`).join("\r\n")}\r\n`),
    });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };
  const exact = await upload(["Exone", "Extwo"]);
  expect(exact.plan).toMatchObject({ cap: n + 2, active_students: n, reached: false, after_import: n + 2, will_exceed: false });
  await call(A, "POST", `/students/imports/${exact.id}/run`, { token: exact.token });
  expect(await usage(A)).toEqual({ cap: n + 2, active_students: n + 2, reached: true });
  const over = await upload(["Ovone", "Ovtwo"]);
  expect(over.plan).toMatchObject({ reached: true, after_import: n + 4, will_exceed: true });
  await call(A, "POST", `/students/imports/${over.id}/run`, { token: over.token });
  expect((await usage(A)).active_students).toBe(n + 4);
});

test("console: module off and on keeps the cap", async ({ browser }) => {
  await setModule(A, "students", true, { students_cap: 4321 });
  const page = await superPage(browser);
  await page.goto(`${WEB_PLAT}/platform/schools/${schoolId[A]}`);
  const toggle = page.getByRole("switch", { name: "Students" });
  for (const want of [false, true]) {
    await toggle.click();
    await expect.poll(async () => (await moduleOf(A, "students")).enabled, { timeout: 20_000 }).toBe(want);
    expect((await moduleOf(A, "students")).limits).toEqual({ students_cap: 4321 });
    const res = await api.get(`${API}/api/v1/students/plan-usage`, { headers: { "X-Tenant": A, Authorization: `Bearer ${token[A]}` } });
    expect(res.ok()).toBe(want);
  }
  await page.reload();
  await expect(page.getByRole("main").getByText("of 4,321")).toBeVisible();
  await page.context().close();
});

test("a switch without limits running beside a limit change never undoes it (25 rounds)", async () => {
  for (let i = 1; i <= 25; i++) {
    const change = () => setModule(A, "students", true, { students_cap: 1000 + i });
    const flip = () => setModule(A, "students", i % 3 === 0 ? false : true);
    await Promise.all(i % 2 ? [flip(), change(), flip(), flip()] : [change(), flip(), flip(), flip()]);
    expect((await moduleOf(A, "students")).limits, `round ${i}`).toEqual({ students_cap: 1000 + i });
  }
  await setModule(A, "students", true);
});

test("discount reason: by the student's branch, for waive or approve only", async () => {
  const main = await mainBranch(A);
  const other = (await call(A, "POST", "/branches", { name: `Edge ${RUN}` })).id;
  const student = (await admit(A, "Reason", main)).id;
  const head = (await call(A, "POST", "/fees/heads", { name: `Edge fee ${RUN}`, frequency: "monthly" })).id;
  const month = (await call(A, "GET", "/fees/collections/today")).date.slice(0, 7);
  await call(A, "POST", "/fees/discounts", { student_id: student, fee_head_id: head, type: "waiver", first_period: month, last_period: month, reason: `Secret ${RUN}` });
  const view = ["fees.view", "students.view"];
  const cases: [string, { permissions: string[]; branch_id: string | null }[], boolean][] = [
    ["view", [{ permissions: view, branch_id: null }], false],
    ["waive-here", [{ permissions: [...view, "fees.waive"], branch_id: main }], true],
    ["approve-here", [{ permissions: [...view, "fees.approve"], branch_id: main }], true],
    ["approve-all", [{ permissions: [...view, "fees.approve"], branch_id: null }], true],
    ["waive-elsewhere", [{ permissions: view, branch_id: main }, { permissions: [...view, "fees.waive", "fees.approve"], branch_id: other }], false],
  ];
  for (const [name, roles, sees] of cases) {
    const t = await userWith(A, `qa-${name}-${RUN}`, roles);
    for (const path of [`/fees/discounts?student_id=${student}`, `/fees/students/${student}/discounts`, `/fees/students/${student}`]) {
      const res = await api.get(`${API}/api/v1${path}`, { headers: { "X-Tenant": A, Authorization: `Bearer ${t}` } });
      if (!res.ok()) continue;
      const body = await res.text();
      if (!sees) expect(body, `${name} ${path}`).not.toContain(`Secret ${RUN}`);
      else if (path.startsWith("/fees/discounts")) expect(body, `${name} ${path}`).toContain(`Secret ${RUN}`);
    }
  }
});

test("staff report: late counts; long and Urdu names fit at 360, 768 and 1280; CSV follows the filter", async ({ page }) => {
  const branch = (await call(A, "POST", "/branches", { name: `Staff ${RUN}` })).id;
  const names = {
    late: `محمد عبدالرحمن صدیقی القادری ${RUN}`,
    absent: `Muhammad Abdul Rehman Siddiqui Qadri Chishti Naqshbandi ${"x".repeat(40)} ${RUN}`,
    present: `Present ${RUN}`,
    leave: `Leave ${RUN}`,
  };
  const ids: Record<string, string> = {};
  for (const [k, name] of Object.entries(names)) ids[k] = (await call(A, "POST", "/students/staff", { name, branch_id: branch })).id;
  const { today } = await call(A, "GET", `/attendance/staff/sheet?branch_id=${branch}`);
  await call(A, "PUT", "/attendance/staff/sheet", { branch_id: branch, date: today, records: [{ staff_id: ids.late, status: "L" }, { staff_id: ids.absent, status: "A" }, { staff_id: ids.present, status: "P" }, { staff_id: ids.leave, status: "LV" }] });
  const url = `/admin/attendance/staff/report?branch_id=${branch}&month=${today.slice(0, 7)}`;
  await signIn(page, A);
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [query, count] of [["", 4], ["&only_absent_late=true", 2]] as const) {
      await page.goto(url + query);
      const rows = width < 768 ? page.getByTestId("staff-report-row") : page.locator("main tbody tr");
      await expect(rows, `${width}${query}`).toHaveCount(count);
      await expect(rows.filter({ hasText: names.late })).toBeVisible();
      expect(await noHScroll(page), `page ${width}${query}`).toBe(true);
      if (width >= 768) expect(await page.getByRole("table").evaluate((t) => t.parentElement!.scrollWidth <= t.parentElement!.clientWidth), `table ${width}`).toBe(true);
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download CSV" }).click()]);
      const csv = await readFile(await download.path(), "utf8");
      expect(csv).toContain(names.late);
      expect(csv).toContain(names.absent);
      expect(csv.includes(names.present)).toBe(count === 4);
      expect(csv.includes(names.leave)).toBe(count === 4);
    }
  }
});

test("two schools at once: each sees its own cap, count and staff", async ({ browser }) => {
  const count: Record<string, number> = {};
  for (const s of [A, B]) {
    await admit(s, "Ahmed Khan", await mainBranch(s));
    count[s] = (await usage(s)).active_students;
  }
  await setCap(A, 1);
  await setCap(B, 100_000);
  expect(await usage(A)).toEqual({ cap: 1, active_students: count[A], reached: true });
  expect(await usage(B)).toEqual({ cap: 100_000, active_students: count[B], reached: false });
  const pages = await Promise.all(
    [A, B].map(async (s) => {
      const page = await (await browser.newContext({ viewport: { width: 360, height: 800 } })).newPage();
      await signIn(page, s);
      await page.goto("/admin/students");
      await expect(page.getByRole("heading", { name: "Students", exact: true })).toBeVisible();
      return page;
    }),
  );
  await expect(notice(pages[0]!)).toContainText(`Your plan covers 1 students, you have ${count[A]!.toLocaleString("en-PK")}.`);
  await expect(notice(pages[1]!)).toHaveCount(0);
  const bBranch = await mainBranch(B);
  await pages[1]!.goto(`/admin/attendance/staff/report?branch_id=${bBranch}&only_absent_late=true`);
  await expect(pages[1]!.getByRole("main")).not.toContainText(`Present ${RUN}`);
  await expect(pages[1]!.getByRole("main")).not.toContainText("محمد عبدالرحمن");
  for (const p of pages) await p.context().close();
  const list = (await plat("GET", "/schools?page_size=100")).items as { slug: string; students_count: number; students_cap: number; over_cap: boolean }[];
  expect(list.find((s) => s.slug === A)).toMatchObject({ students_count: count[A], students_cap: 1, over_cap: true });
  expect(list.find((s) => s.slug === B)).toMatchObject({ students_count: count[B], students_cap: 100_000, over_cap: false });
});
