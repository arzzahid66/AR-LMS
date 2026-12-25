import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

// What the office sees on other forms while a 2,000-row import is running (M2): admission, a brother or
// sister, a new staff member and a class's attendance, and generating challans. Each press either saves, or says an import is running
// and that nothing was saved (never "could not reach"), keeps what was typed, and works when pressed again. Writes a lot of students in city-grammar: run on a throwaway database.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const BIG = `Run ${RUN}`;
const SMALL = `Small ${RUN}`;
const HEADER = "admission_no,first_name,last_name,gender,date_of_birth,admitted_on,class,section,roll_no,guardian_name,relation,phone,cnic,family_no,address";

test.skip(!process.env.QA_PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ timeout: 180_000 });

let api: APIRequestContext;
let headers: Record<string, string>;
let branch = "";
let session = "";
let smallSection = "";
let older = "";
let users = 0;

const get = async (path: string) => (await api.get(`${API}/api/v1${path}`, { headers })).json();
const post = async (path: string, data: unknown) => {
  const res = await api.post(`${API}/api/v1${path}`, { headers, data });
  expect(res.ok(), `${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
};
const found = async (q: string) => (await get(`/students?q=${encodeURIComponent(q)}&page_size=1`)).total as number;

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext({ extraHTTPHeaders: { "X-Tenant": S } });
  const login = await (await api.post(`${API}/api/v1/auth/login`, { data: { username: "admin", password: PW } })).json();
  headers = { Authorization: `Bearer ${login.access_token}` };
  branch = (await get("/branches")).find((b: { is_main: boolean }) => b.is_main).id;
  session = (await get("/academic-sessions")).find((s: { is_current: boolean }) => s.is_current).id;
  const big = await post("/students/classes", { name: BIG, level_order: 1, branch_id: branch });
  await post("/students/sections", { name: "A", class_id: big.id });
  const small = await post("/students/classes", { name: SMALL, level_order: 2, branch_id: branch });
  smallSection = (await post("/students/sections", { name: "A", class_id: small.id })).id;
  for (const name of ["Aliya", "Bilal", "Careem"]) {
    const s = await post("/students", { first_name: name, last_name: RUN, section_id: smallSection, guardians: [{ first_name: "G", relation: "father" }] });
    older ||= s.id;
  }
});

test.afterAll(async () => {
  await api.dispose();
});

/** Uploads 2,000 rows as a new office user; `start()` presses Import and leaves it running. */
async function bigImport() {
  const username = `qa-run-${RUN}-${++users}`;
  const roles = await get("/roles");
  const user = await post("/users", { username, temporary_password: "Temp-QA-pass-12345" });
  await post(`/users/${user.id}/roles`, { role_id: roles.find((r: { key: string }) => r.key === "admin").id, branch_id: null });
  const signIn = async (password: string) => (await (await api.post(`${API}/api/v1/auth/login`, { data: { username, password } })).json()).access_token as string;
  const first = await signIn("Temp-QA-pass-12345");
  expect((await api.post(`${API}/api/v1/auth/change-password`, { headers: { Authorization: `Bearer ${first}` }, data: { current_password: "Temp-QA-pass-12345", new_password: "Office-QA-pass-77!" } })).ok()).toBe(true);
  const auth = { Authorization: `Bearer ${await signIn("Office-QA-pass-77!")}` };
  const rows = Array.from({ length: 2000 }, (_, i) => ["", `R${users}x${i}`, `Bulk${RUN}`, "male", "2015-03-25", "", BIG, "A", "", `Parent${i} Khan`, "father", "", "", "", ""].join(","));
  const up = await (await api.post(`${API}/api/v1/students/imports?branch_id=${branch}&session_id=${session}`, { headers: { ...auth, "Content-Type": "text/csv" }, data: Buffer.from(`${[HEADER, ...rows].join("\r\n")}\r\n`), timeout: 90_000 })).json();
  expect(up.totals.ready).toBe(2000);
  return async () => {
    const started = Date.now();
    let ended = 0;
    const done = api.post(`${API}/api/v1/students/imports/${up.id}/run`, { headers: auth, data: { token: up.token }, timeout: 120_000 }).then((res) => {
      ended = Date.now();
      return res;
    });
    await new Promise((wait) => setTimeout(wait, 1800));
    return {
      running: () => ended === 0,
      finish: async () => {
        expect((await done).status()).toBe(200);
        console.log(`  the import itself took ${ended - started} ms`);
      },
    };
  };
}

async function signIn(page: Page) {
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

const BUSY = "A student import is running. Nothing was saved. Please try again in a moment.";
/** What the screen said: "saved", or the alert's text, which must then be exactly the import message. */
async function outcome(page: Page, saved: Locator) {
  await expect(saved.or(alert(page)).first()).toBeVisible({ timeout: 30_000 });
  if (await saved.isVisible()) return "saved";
  await expect(alert(page)).toHaveText(BUSY);
  return BUSY;
}

const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const alert = (page: Page) => page.locator("main").getByRole("alert").filter({ hasText: /./ }).first();

test("admission of a new family", async ({ page }) => {
  const start = await bigImport();
  await signIn(page);
  await page.goto("/admin/students/new");
  await page.getByLabel("First name").fill("Newfam");
  await page.getByLabel("Last name").fill(RUN);
  await page.getByLabel("Class and section").selectOption({ label: `${SMALL} - A` });
  await page.getByLabel("Guardian name", { exact: true }).fill("Tariq Qureshi");
  await page.getByLabel("Phone").first().fill("0321 5551234");
  const run = await start();
  const pressed = Date.now();
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(alert(page)).toBeVisible({ timeout: 30_000 });
  console.log(`  admission answered after ${Date.now() - pressed} ms, import still running: ${run.running()}: "${await alert(page).innerText()}"`);
  await expect(alert(page)).toHaveText(BUSY);
  await expect(page.getByLabel("First name")).toHaveValue("Newfam");
  await expect(page.getByLabel("Guardian name", { exact: true })).toHaveValue("Tariq Qureshi");
  await expect(page.getByLabel("Phone").first()).toHaveValue("0321 5551234");
  await expect(page.getByLabel("Class and section").locator("option:checked")).toHaveText(`${SMALL} - A`);
  await noSideScroll(page);
  await run.finish();
  expect(await found(`Newfam ${RUN}`)).toBe(0);
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: `Newfam ${RUN}` })).toBeVisible({ timeout: 15_000 });
  expect(await found(`Newfam ${RUN}`)).toBe(1);
});

test("a brother or sister added to a family", async ({ page }) => {
  const start = await bigImport();
  await signIn(page);
  await page.goto(`/admin/students/${older}`);
  await page.getByRole("link", { name: "Add a brother or sister" }).click();
  await expect(page.getByText(/Adding a brother or sister to family/)).toBeVisible();
  await page.getByLabel("First name").fill("Sibling");
  await page.getByLabel("Last name").fill(RUN);
  const run = await start();
  const pressed = Date.now();
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(alert(page)).toBeVisible({ timeout: 30_000 });
  console.log(`  sibling answered after ${Date.now() - pressed} ms, import still running: ${run.running()}: "${await alert(page).innerText()}"`);
  await expect(alert(page)).toHaveText(BUSY);
  await expect(page.getByLabel("First name")).toHaveValue("Sibling");
  await expect(page.getByText(/Adding a brother or sister to family/)).toBeVisible();
  await run.finish();
  expect(await found(`Sibling ${RUN}`)).toBe(0);
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: `Sibling ${RUN}` })).toBeVisible({ timeout: 15_000 });
  expect(await found(`Sibling ${RUN}`)).toBe(1);
});

test("a new staff member", async ({ page }) => {
  const start = await bigImport();
  await signIn(page);
  await page.goto("/admin/staff/new");
  await page.getByLabel("Full name").fill(`Staffer ${RUN}`);
  const run = await start();
  const pressed = Date.now();
  const add = page.getByRole("button", { name: "Add staff member" });
  await add.click();
  const list = page.getByRole("heading", { name: "Staff", exact: true });
  const first = await outcome(page, list);
  console.log(`  staff answered after ${Date.now() - pressed} ms, import still running: ${run.running()}: "${first}"`);
  await run.finish();
  const staff = async () => {
    const found = await get(`/students/staff?q=${encodeURIComponent(`Staffer ${RUN}`)}`);
    return (found.items ?? found) as unknown[];
  };
  if (first !== "saved") {
    await expect(page.getByLabel("Full name")).toHaveValue(`Staffer ${RUN}`);
    expect(await staff()).toHaveLength(0);
    await add.click();
  }
  await expect(page).toHaveURL(/\/admin\/staff$/, { timeout: 30_000 });
  expect(await staff()).toHaveLength(1);
});

test("a class's attendance", async ({ page }) => {
  const start = await bigImport();
  await signIn(page);
  await page.goto(`/admin/attendance/${smallSection}`);
  await page.getByRole("button", { name: `Absent: Bilal ${RUN}` }).click();
  const save = page.getByRole("button", { name: /^Save attendance \(\d+\)$/ });
  await expect(save).toBeEnabled();
  const run = await start();
  const pressed = Date.now();
  await save.click();
  const saved = page.getByRole("status").filter({ hasText: "Attendance saved." });
  const first = await outcome(page, saved);
  console.log(`  attendance answered after ${Date.now() - pressed} ms, import still running: ${run.running()}: "${first}"`);
  await run.finish();
  const marks = async () =>
    Object.values(Object.fromEntries(((await get(`/attendance/sections/${smallSection}`)).students as { student_id: string; status: string | null }[]).map((s) => [s.student_id, s.status])));
  if (first !== "saved") {
    expect((await marks()).filter(Boolean)).toEqual([]); // "Nothing was saved" is true
    await expect(page.getByRole("button", { name: `Absent: Bilal ${RUN}` })).toHaveAttribute("aria-pressed", "true"); // marks kept
    await save.click();
    await expect(saved).toBeVisible({ timeout: 30_000 });
  }
  const after = await marks();
  expect(after.filter((m) => m === "A")).toHaveLength(1);
  expect(after.filter((m) => m !== "A" && m !== "P")).toEqual([]);
});

test("a brother or sister with a typed admission number, into a class", async ({ page }) => {
  const start = await bigImport();
  await signIn(page);
  await page.goto(`/admin/students/${older}`);
  await page.getByRole("link", { name: "Add a brother or sister" }).click();
  await expect(page.getByText(/Adding a brother or sister to family/)).toBeVisible();
  await page.getByLabel("First name").fill("Typed");
  await page.getByLabel("Last name").fill(RUN);
  await page.getByLabel(/^Admission number/).fill(`T-${RUN}`);
  await page.getByLabel("Class and section").selectOption({ label: `${SMALL} - A` });
  const run = await start();
  const pressed = Date.now();
  await page.getByRole("button", { name: "Add student" }).click();
  const made = page.getByRole("heading", { name: `Typed ${RUN}` });
  const first = await outcome(page, made);
  console.log(`  typed number answered after ${Date.now() - pressed} ms, import still running: ${run.running()}: "${first}"`);
  await run.finish();
  if (first !== "saved") {
    await expect(page.getByLabel(/^Admission number/)).toHaveValue(`T-${RUN}`);
    await expect(page.getByLabel("Class and section").locator("option:checked")).toHaveText(`${SMALL} - A`);
    expect(await found(`Typed ${RUN}`)).toBe(0); // "Nothing was saved" is true
    await page.getByRole("button", { name: "Add student" }).click();
    await expect(made).toBeVisible({ timeout: 15_000 });
  }
  expect(await found(`Typed ${RUN}`)).toBe(1);
});

function totp() {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [..."JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"].map((c) => A.indexOf(c).toString(2).padStart(5, "0")).join(""); // seed fixture
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(msg).digest();
  return String((h.readUInt32BE(h[h.length - 1]! & 0xf) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Turns fees on for the school; returns how to put it back. */
async function feesOn() {
  const plat = `${process.env.PLATFORM_URL ?? "http://127.0.0.1:8001"}/platform/v1`;
  let token = "";
  for (let attempt = 0; attempt < 3 && !token; attempt++) {
    const step = await (await api.post(`${plat}/auth/login`, { data: { email: "super@fss.localhost", password: "fss-dev-super-2026" } })).json();
    const res = await api.post(`${plat}/auth/totp`, { data: { challenge_token: step.challenge_token, code: totp() } });
    if (res.ok()) token = (await res.json()).access_token;
    else await new Promise((done) => setTimeout(done, 31_000 - (Date.now() % 30_000))); // code already used
  }
  const auth = { Authorization: `Bearer ${token}` };
  const list = await (await api.get(`${plat}/schools`, { headers: auth })).json();
  const school = ((list.items ?? list) as { id: string; slug: string }[]).find((s) => s.slug === S)!;
  const detail = await (await api.get(`${plat}/schools/${school.id}`, { headers: auth })).json();
  const fees = (detail.modules as { module_key: string; enabled: boolean; limits: object }[]).find((m) => m.module_key === "fees")!;
  const set = async (enabled: boolean) => expect((await api.put(`${plat}/schools/${school.id}/modules/fees`, { headers: auth, data: { enabled, limits: fees.limits } })).status()).toBe(200);
  await set(true);
  return () => set(fees.enabled);
}

const sql = (query: string) => execSync(`docker exec ${process.env.QA_PSQL} psql -U postgres -d fss -tAc "${query}"`).toString().trim();
const challans = () => Number(sql(`select count(*) from fee_challans where section_id = '${smallSection}'`));

test("generating challans for an existing class", async ({ page }) => {
  const restore = await feesOn();
  console.log("  fees on");
  try {
    const head = await post("/fees/heads", { name: `Tuition ${RUN}`, frequency: "monthly" });
    const classId = sql(`select class_id from sections where id = '${smallSection}'`);
    const set = await api.put(`${API}/api/v1/fees/structures/${classId}`, { headers, data: { items: [{ fee_head_id: head.id, amount_minor: 250050 }] } });
    expect(set.ok(), await set.text()).toBe(true);
    console.log("  fee set");
    const start = await bigImport();
    await signIn(page);
    await page.goto("/admin/fees/generate");
    console.log("  on the generate page");
    await page.getByLabel(/^Class/).selectOption({ label: SMALL });
    await page.getByLabel("Due date").fill(new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10));
    await page.getByRole("button", { name: "Preview" }).click();
    const create = page.getByRole("button", { name: /^Create challans: \d+$/ });
    await expect(create).toBeVisible();
    const expected = Number((await create.innerText()).match(/\d+/)![0]);
    expect(expected).toBeGreaterThanOrEqual(3);
    expect(challans()).toBe(0);
    const run = await start();
    const pressed = Date.now();
    await create.click();
    const done = page.getByRole("status").filter({ hasText: "Challans created:" });
    await expect(done.or(alert(page)).first()).toBeVisible({ timeout: 30_000 });
    console.log(`  challans answered after ${Date.now() - pressed} ms, import still running: ${run.running()}`);
    await expect(alert(page)).toHaveText(BUSY);
    expect(challans()).toBe(0);
    await noSideScroll(page);
    await run.finish();
    expect(challans()).toBe(0); // nothing arrives late
    await create.click();
    await expect(done).toContainText(`Challans created: ${expected}.`, { timeout: 30_000 });
    expect(challans()).toBe(expected);
    expect(sql(`select count(distinct student_id) from fee_challans where section_id = '${smallSection}'`)).toBe(String(expected));
  } finally {
    await restore();
  }
});
