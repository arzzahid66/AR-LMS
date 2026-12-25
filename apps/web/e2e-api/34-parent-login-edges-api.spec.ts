import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

// QA edges for parent logins (M2): office URLs and APIs for parents and teachers, two schools with the same
// phone and name, staff with the same number, lockout, double click and two tabs, open sessions, module off,
// the "busy" texts and offline sign-out. Writes in both seed schools and locks a table: throwaway database
// only. QA_PSQL = a psql command for that database.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const PSQL = process.env.QA_PSQL ?? "";
const A = "city-grammar";
const B = "al-noor";
const RUN = Date.now().toString(36);
const PHONE = `0311${String(Date.now()).slice(-7)}`;
const NAME = { first_name: "Muhammad", last_name: "Akram" };
const OWN = "Parent-own-pass-77!";
const BUSY = "The server is busy. Try again in a moment.";

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 150_000 });

let api: APIRequestContext;
const admin: Record<string, string> = {};
type Family = { student: string; guardian: string; username: string; password: string };
const fam: Record<string, Family> = {};
let teacher = "";

const as = (school: string, token?: string) => ({ "X-Tenant": school, ...(token ? { Authorization: `Bearer ${token}` } : {}) });
const req = (method: string, school: string, path: string, data?: unknown, token = admin[school]) => api.fetch(`${API}/api/v1${path}`, { method, headers: as(school, token), data });
async function ok(method: string, school: string, path: string, data?: unknown, token = admin[school]) {
  const res = await req(method, school, path, data, token);
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const signInApi = (school: string, username: string, password: string) => req("POST", school, "/auth/login", { username, password }, "");

/** A parent or staff user who has chosen their own password; returns the access token. */
async function settle(school: string, username: string, temporary: string, next: string) {
  const first = (await (await signInApi(school, username, temporary)).json()).access_token as string;
  await ok("POST", school, "/auth/change-password", { current_password: temporary, new_password: next }, first);
  return (await (await signInApi(school, username, next)).json()).access_token as string;
}
const childrenOf = async (school: string, token: string) => ((await ok("GET", school, "/parent/children", undefined, token)) as { id: string }[]).map((c) => c.id);
const parentToken = async (school: string) => (await (await signInApi(school, fam[school]!.username, fam[school]!.password)).json()).access_token as string;

async function newStudent(school: string, first: string, extra: Record<string, unknown>) {
  const branch = (await ok("GET", school, "/branches")).find((b: { is_main: boolean }) => b.is_main).id;
  return ok("POST", school, "/students", { first_name: first, last_name: RUN, branch_id: branch, ...extra });
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  for (const s of [A, B]) {
    admin[s] = (await (await signInApi(s, "admin", PW)).json()).access_token;
    const student = await newStudent(s, "Ahmed", { guardians: [{ ...NAME, relation: "father", phone: PHONE }] });
    fam[s] = { student: student.id, guardian: student.guardians[0].id, username: "", password: OWN };
  }
});

test.afterAll(async () => {
  await api.dispose();
});

async function signIn(page: Page, school: string, user: string, password: string) {
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(user);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}
const fresh = async (browser: Browser, width = 360) => (await browser.newContext({ viewport: { width, height: 800 } })).newPage();
const panel = (page: Page) => page.getByRole("group", { name: `Parent app login of ${NAME.first_name} ${NAME.last_name}` });
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test("two schools, same phone and same parent name: two logins, each sees only its own child", async () => {
  for (const s of [A, B]) {
    const state = await ok("GET", s, `/students/guardians/${fam[s]!.guardian}/login`);
    expect(state.suggested_username, `suggested in ${s}`).toBe(PHONE);
    const made = await ok("POST", s, `/students/guardians/${fam[s]!.guardian}/login`, { username: PHONE });
    fam[s]!.username = PHONE;
    await settle(s, PHONE, made.temporary_password, s === A ? OWN : `${OWN}b`);
    fam[s]!.password = s === A ? OWN : `${OWN}b`;
  }
  const [ta, tb] = [await parentToken(A), await parentToken(B)];
  expect(await childrenOf(A, ta)).toEqual([fam[A]!.student]);
  expect(await childrenOf(B, tb)).toEqual([fam[B]!.student]);
  // One school's password, token or ids are nothing in the other.
  expect((await signInApi(B, PHONE, OWN)).status()).toBe(401);
  expect((await req("GET", B, "/parent/children", undefined, ta)).status()).toBe(401);
  for (const path of ["", "/reset-password", "/disable"]) {
    const res = await req(path ? "POST" : "GET", B, `/students/guardians/${fam[A]!.guardian}/login${path}`);
    expect(res.status(), `school B on school A's guardian ${path}`).toBe(404);
  }
});

test("a parent: every office API refused, every office and teacher page goes to /parent", async ({ page }) => {
  const token = await parentToken(A);
  const spec = JSON.parse(readFileSync("../../packages/api-client/openapi.json", "utf8")) as { paths: Record<string, Record<string, unknown>> };
  const open = /^\/(api\/v1\/(auth|tenant|parent)|health)/;
  const wrong: string[] = [];
  let tried = 0;
  for (const [path, methods] of Object.entries(spec.paths)) {
    if (open.test(path)) continue;
    for (const method of Object.keys(methods)) {
      const url = path.replace(/\{(\w+)\}/g, (_, name) => (name === "student_id" ? fam[A]!.student : name === "guardian_id" ? fam[A]!.guardian : name === "module_key" ? "fees" : "00000000-0000-4000-8000-000000000001"));
      const res = await api.fetch(`${API}${url}`, { method: method.toUpperCase(), headers: as(A, token), data: method === "get" || method === "delete" ? undefined : {} });
      tried++;
      if (![403, 404, 422].includes(res.status())) wrong.push(`${method} ${path}: ${res.status()}`);
      // 422 = the body was refused before the permission check; a read must never get that far.
      if (method === "get" && res.status() === 422 && !path.includes("{")) {
        const again = await res.text();
        expect(again).not.toContain(RUN);
      }
    }
  }
  console.log(`  office routes tried as a parent: ${tried}`);
  expect(wrong).toEqual([]);

  await signIn(page, A, fam[A]!.username, fam[A]!.password);
  await expect(page).toHaveURL(/\/parent$/);
  const id = fam[A]!.student;
  const pages = ["/home", "/admin", "/admin/academics", "/admin/attendance", `/admin/attendance/${id}`, "/admin/attendance/staff", "/admin/attendance/staff/report", "/admin/fees", "/admin/fees/collect", "/admin/fees/setup", "/admin/fees/discounts", "/admin/fees/reports", `/admin/fees/students/${id}`, `/admin/fees/receipts/${id}`, "/admin/settings", "/admin/settings/users", "/admin/settings/roles", "/admin/staff", "/admin/students", "/admin/students/new", "/admin/students/import", `/admin/students/${id}`, "/teacher", "/teacher/attendance"];
  for (const path of pages) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/parent$/);
  }
  for (const path of ["/admin/fees/pdf?kind=class", "/admin/students/import/template", `/admin/attendance/staff/report/download?branch_id=${id}`, "/admin/fees/reports/month/download"]) {
    const res = await page.context().request.get(path, { maxRedirects: 0 });
    expect(res.headers()["content-type"] ?? "", `${path}: ${res.status()}`).not.toMatch(/csv|pdf/);
  }
});

test("a teacher: no parent pages, and cannot create or touch a parent login", async ({ page }) => {
  teacher = `t-${RUN}`;
  const user = await ok("POST", A, "/users", { username: teacher, temporary_password: "Temp-QA-pass-12345" });
  const role = (await ok("GET", A, "/roles")).find((r: { key: string }) => r.key === "teacher").id;
  await ok("POST", A, `/users/${user.id}/roles`, { role_id: role, branch_id: null });
  const token = await settle(A, teacher, "Temp-QA-pass-12345", PW);
  for (const path of ["", "/reset-password", "/disable", "/enable"]) {
    const res = await req(path ? "POST" : "GET", A, `/students/guardians/${fam[A]!.guardian}/login${path}`, path ? {} : undefined, token);
    if (!path && res.ok()) {
      const state = await res.json();
      expect([state.username, state.manageable, state.suggested_username]).toEqual([null, false, null]);
    } else expect([403, 404], `teacher ${path}: ${res.status()}`).toContain(res.status());
  }
  expect((await req("GET", A, "/parent/children", undefined, token)).status()).toBe(403);
  await signIn(page, A, teacher, PW);
  await expect(page).toHaveURL(/\/home$/);
  for (const path of ["/parent", "/parent/more"]) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/home$/);
  }
});

test("a guardian who is also staff keeps the staff account apart", async () => {
  const phone = `0322${PHONE.slice(4)}`;
  const staff = await ok("POST", A, "/users", { username: phone, temporary_password: "Temp-QA-pass-12345" });
  const role = (await ok("GET", A, "/roles")).find((r: { key: string }) => r.key === "teacher").id;
  await ok("POST", A, `/users/${staff.id}/roles`, { role_id: role, branch_id: null });
  await settle(A, phone, "Temp-QA-pass-12345", PW);
  const student = await newStudent(A, "Staffchild", { guardians: [{ first_name: "Rabia", relation: "mother", phone }] });
  const path = `/students/guardians/${student.guardians[0].id}/login`;
  const state = await ok("GET", A, path);
  expect(state.state).toBe("none");
  expect(state.suggested_username).not.toBe(phone);
  const taken = await req("POST", A, path, { username: phone });
  expect(taken.status()).toBe(409);
  const made = await ok("POST", A, path, { username: (await taken.json()).suggested_username });
  expect(made.login.username).not.toBe(phone);
  expect((await signInApi(A, phone, PW)).status()).toBe(200); // the staff login is untouched
});

test("locked after wrong tries: one plain message, and a new password from the office clears it", async ({ page }) => {
  for (let i = 0; i < 8; i++) expect((await signInApi(B, fam[B]!.username, "wrong-password-1")).status()).toBe(401);
  await signIn(page, B, fam[B]!.username, fam[B]!.password);
  await expect(page.locator("main, body").getByRole("alert").filter({ hasText: /./ }).first()).toContainText("Wrong username or password. After several wrong tries");
  await noSideScroll(page);
  const made = await ok("POST", B, `/students/guardians/${fam[B]!.guardian}/login/reset-password`);
  await settle(B, fam[B]!.username, made.temporary_password, `${OWN}c`);
  fam[B]!.password = `${OWN}c`;
  await signIn(page, B, fam[B]!.username, fam[B]!.password);
  await expect(page).toHaveURL(/\/parent$/);
});

test("double click and two tabs: one login, one password that works; a reset ends the open session", async ({ browser }) => {
  const student = await newStudent(A, "Twice", { guardians: [{ first_name: NAME.first_name, last_name: NAME.last_name, relation: "father" }] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const one = await context.newPage();
  await signIn(one, A, "admin", PW);
  await expect(one).toHaveURL(/\/home$/);
  await one.goto(`/admin/students/${student.id}`);
  const two = await context.newPage();
  await two.goto(`/admin/students/${student.id}`);
  const name = `twice-${RUN}`;
  await panel(one).getByLabel("Username for this parent").fill(name);
  await panel(two).getByLabel("Username for this parent").fill(`${name}-b`);
  await panel(one).getByRole("button", { name: "Create login" }).dblclick();
  await expect(panel(one).getByTestId("temp-password")).toBeVisible();
  const first = (await panel(one).getByTestId("temp-password").innerText()).trim();
  await panel(two).getByRole("button", { name: "Create login" }).click();
  await expect(panel(two).getByRole("alert")).toContainText("already has a login");
  await expect(panel(two).getByText("Active", { exact: true })).toBeVisible();
  await expect(panel(two).getByTestId("temp-password")).toHaveCount(0);
  const token = await settle(A, name, first, OWN);
  expect(await childrenOf(A, token)).toEqual([student.id]);
  expect((await signInApi(A, `${name}-b`, OWN)).status()).toBe(401);

  const parent = await fresh(browser);
  await signIn(parent, A, name, OWN);
  await expect(parent.getByTestId("child-card")).toContainText(`Twice ${RUN}`);
  await two.reload();
  await panel(two).getByRole("button", { name: "New password" }).click();
  await panel(two).getByRole("button", { name: "Yes, make a new password" }).dblclick();
  const next = (await panel(two).getByTestId("temp-password").innerText()).trim();
  await two.waitForLoadState("networkidle");
  await expect(panel(two).getByTestId("temp-password")).toHaveText(next);
  expect((await signInApi(A, name, next)).status()).toBe(200);
  expect((await signInApi(A, name, OWN)).status()).toBe(401);
  expect((await req("GET", A, "/parent/children", undefined, token)).status()).toBe(401);
  await parent.reload();
  await expect(parent).toHaveURL(/\/login/);
  await expect(parent.getByTestId("child-card")).toHaveCount(0);
  await parent.context().close();
  await context.close();
});

test("an open parent session: inactive child is marked, an unlinked child goes, module off closes it", async ({ page }) => {
  const second = await newStudent(A, "Second", { family_id: (await ok("GET", A, `/students/${fam[A]!.student}`)).family.id, guardians: [] });
  await signIn(page, A, fam[A]!.username, fam[A]!.password);
  await expect(page.getByRole("button", { name: `Second ${RUN}` })).toBeVisible();
  await ok("PUT", A, `/students/${second.id}/status`, { status: "inactive" });
  await page.reload();
  await page.getByRole("button", { name: `Second ${RUN}` }).click();
  await expect(page.getByTestId("child-card")).toContainText(`Second ${RUN}`);
  await expect(page.getByTestId("child-card")).toContainText("Your child is marked as not attending.");
  await noSideScroll(page);
  // Unlink needs a second guardian on the child.
  await ok("POST", A, `/students/${second.id}/guardians`, { first_name: "Nadia", relation: "mother" });
  await ok("DELETE", A, `/students/${second.id}/guardians/${fam[A]!.guardian}`);
  await page.reload();
  await expect(page.getByTestId("child-card")).toContainText(`Ahmed ${RUN}`);
  await expect(page.getByRole("button", { name: `Second ${RUN}` })).toHaveCount(0);

  let token = "";
  const code = () => {
    const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const bits = [..."JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"].map((c) => abc.indexOf(c).toString(2).padStart(5, "0")).join(""); // seed fixture
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
    const h = createHmac("sha1", Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))).update(msg).digest();
    return String((h.readUInt32BE(h[h.length - 1]! & 0xf) & 0x7fffffff) % 1_000_000).padStart(6, "0");
  };
  for (let i = 0; i < 3 && !token; i++) {
    const step = await (await api.post(`${PLAT}/platform/v1/auth/login`, { data: { email: "super@fss.localhost", password: "fss-dev-super-2026" } })).json();
    const res = await api.post(`${PLAT}/platform/v1/auth/totp`, { data: { challenge_token: step.challenge_token, code: code() } });
    if (res.ok()) token = (await res.json()).access_token;
    else await new Promise((done) => setTimeout(done, 31_000 - (Date.now() % 30_000)));
  }
  const su = { Authorization: `Bearer ${token}` };
  const school = (await (await api.get(`${PLAT}/platform/v1/schools?q=${A}`, { headers: su })).json()).items.find((s: { slug: string }) => s.slug === A).id;
  const set = async (enabled: boolean) => expect((await api.put(`${PLAT}/platform/v1/schools/${school}/modules/students`, { headers: su, data: { enabled } })).ok()).toBe(true);
  const live = await parentToken(A);
  try {
    await set(false);
    expect((await req("GET", A, "/parent/children", undefined, live)).status()).toBe(403);
    expect((await req("GET", A, `/students/guardians/${fam[A]!.guardian}/login`)).status()).toBe(403);
    await page.reload();
    await expect(page.getByText("Parent app is not available")).toBeVisible();
    await expect(page.getByTestId("child-card")).toHaveCount(0);
    await noSideScroll(page);
  } finally {
    await set(true);
  }
  await page.reload();
  await expect(page.getByTestId("child-card")).toContainText(`Ahmed ${RUN}`);
});

test('a full sign-in queue says "busy" on sign-in, change password and reset link, then works', async ({ browser }) => {
  const signedIn = await fresh(browser);
  await signIn(signedIn, A, "admin", PW);
  await expect(signedIn).toHaveURL(/\/home$/);
  await signedIn.goto("/change-password");
  const reset = await fresh(browser);
  await reset.goto(`/reset-password?school=${A}&token=${"x".repeat(43)}`);
  const login = await fresh(browser);
  await login.goto(`/login?school=${A}`);

  // Sign-ins that cannot finish (writes to users are locked, reads are not) hold this school's turns, and
  // 30 callers keep its waiting places full.
  const lock = spawn(`${PSQL} -v ON_ERROR_STOP=1`, { shell: true, stdio: ["pipe", "ignore", "inherit"] });
  lock.stdin!.end("BEGIN; LOCK TABLE users IN EXCLUSIVE MODE; SELECT pg_sleep(25); COMMIT;\n");
  await new Promise((done) => setTimeout(done, 1500));
  const statuses: number[] = [];
  let stop = false;
  const flood = Array.from({ length: 30 }, async () => {
    while (!stop) {
      statuses.push((await signInApi(A, `nobody-${RUN}`, "wrong-password-1")).status());
      await new Promise((done) => setTimeout(done, 100));
    }
  });
  await new Promise((done) => setTimeout(done, 1500));
  expect(statuses.filter((s) => s === 503).length, "the queue is full").toBeGreaterThan(0);

  await login.getByLabel("Username").fill("admin");
  await login.getByLabel("Password", { exact: true }).fill(PW);
  await login.getByRole("button", { name: "Sign in" }).click();
  await expect(login.getByText(BUSY)).toBeVisible();
  await expect(login.getByLabel("Username")).toHaveValue("admin");
  await noSideScroll(login);

  await signedIn.getByLabel("Current password").fill(PW);
  await signedIn.getByLabel("New password", { exact: true }).fill("Another-pass-2027!");
  await signedIn.getByLabel("Repeat new password").fill("Another-pass-2027!");
  await signedIn.getByRole("button", { name: "Save new password" }).click();
  await expect(signedIn.getByText(BUSY)).toBeVisible();

  await reset.getByLabel("New password", { exact: true }).fill("Another-pass-2027!");
  await reset.getByLabel("Repeat new password").fill("Another-pass-2027!");
  await reset.getByRole("button", { name: /password/i }).click();
  await expect(reset.getByText(BUSY)).toBeVisible();

  stop = true;
  await Promise.all(flood);
  expect(statuses.filter((s) => s >= 500 && s !== 503)).toEqual([]);
  await login.getByLabel("Password", { exact: true }).fill(PW);
  await login.getByRole("button", { name: "Sign in" }).click();
  await expect(login).toHaveURL(/\/home$/, { timeout: 30_000 }); // and the admin password was not changed
  for (const p of [signedIn, reset, login]) await p.context().close();
});

test("signing out without a network keeps you signed in and says so; with a network it signs out", async ({ browser }) => {
  const said = "You are offline, so you are still signed in. Connect to the internet and sign out again.";
  for (const [user, password, path, home] of [
    [fam[A]!.username, fam[A]!.password, "/parent", /\/parent$/],
    [fam[A]!.username, fam[A]!.password, "/parent/more", /\/parent$/],
    [fam[A]!.username, fam[A]!.password, "/change-password", /\/parent$/],
    ["admin", PW, "/home", /\/home$/],
  ] as const) {
    const page = await fresh(browser);
    await signIn(page, A, user, password);
    await expect(page).toHaveURL(home);
    await page.goto(path);
    const buttons = page.getByRole("button", { name: "Sign out" });
    await expect(buttons.first()).toBeVisible();
    const count = await buttons.count();
    await page.context().setOffline(true);
    for (let i = 0; i < count; i++) {
      const message = new Promise<string>((done) => page.once("dialog", (d) => (done(d.message()), void d.accept())));
      await buttons.nth(i).click();
      expect(await message, `${path} button ${i}`).toBe(said);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
    }
    await page.context().setOffline(false);
    await page.reload();
    await expect(page, `${path}: still signed in`).toHaveURL(new RegExp(`${path}$`));
    await buttons.last().click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto(path);
    await expect(page, `${path}: signed out`).toHaveURL(/\/login/);
    await page.context().close();
  }
});
