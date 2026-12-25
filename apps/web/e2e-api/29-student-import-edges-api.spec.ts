import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { request as httpRequest, type ClientRequest } from "node:http";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Student import, the ways it goes wrong for a clerk at 360px: files as Excel saves them, a dropped line on
// upload, an expired sign-in at each step, two tabs, the queue's own answers (429 and, with QA_PSQL set to
// the database container, a real 503), and a 2,000-row file. Writes only in city-grammar.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const CLASS = `Edge ${RUN}`;
const OFFICE_PW = "Office-QA-pass-77!";
const HEADER = "admission_no,first_name,last_name,gender,date_of_birth,admitted_on,class,section,roll_no,guardian_name,relation,phone,cnic,family_no,address";

test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let headers: Record<string, string>;
let branch = "";
let session = "";
let users = 0;

type Line = { first: string; klass?: string; dob?: string; gender?: string; phone?: string; guardian?: string };
const line = (l: Line) =>
  ["", l.first, RUN, l.gender ?? "female", l.dob ?? "2015-03-25", "", l.klass ?? CLASS, "A", "", l.guardian ?? "Imran Malik", "father", l.phone ?? "", "", "", ""].join(",");
const csv = (name: string, lines: string[], sep = ",") => ({
  name,
  mimeType: "text/csv",
  buffer: Buffer.from(`\uFEFF${[HEADER, ...lines].join("\r\n")}\r\n`.replaceAll(",", sep)),
});

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext({ extraHTTPHeaders: { "X-Tenant": S } });
  const login = await (await api.post(`${API}/api/v1/auth/login`, { data: { username: "admin", password: PW } })).json();
  headers = { Authorization: `Bearer ${login.access_token}` };
  const branches = await (await api.get(`${API}/api/v1/branches`, { headers })).json();
  branch = branches.find((b: { is_main: boolean }) => b.is_main).id;
  let sessions = await (await api.get(`${API}/api/v1/academic-sessions`, { headers })).json();
  if (!sessions.some((s: { is_current: boolean }) => s.is_current)) {
    await api.post(`${API}/api/v1/academic-sessions`, { headers, data: { name: `S ${RUN}`, starts_on: "2026-04-01", ends_on: "2027-03-31", is_current: true } });
    sessions = await (await api.get(`${API}/api/v1/academic-sessions`, { headers })).json();
  }
  session = sessions.find((s: { is_current: boolean }) => s.is_current).id;
  const klass = await (await api.post(`${API}/api/v1/students/classes`, { headers, data: { name: CLASS, level_order: 1, branch_id: branch } })).json();
  expect((await api.post(`${API}/api/v1/students/sections`, { headers, data: { name: "A", class_id: klass.id } })).ok()).toBe(true);
});

test.afterAll(async () => {
  await api.dispose();
});

/** A new office user each time: uploads are limited per user. */
async function office() {
  const username = `qa-edge-${RUN}-${++users}`;
  const roles = await (await api.get(`${API}/api/v1/roles`, { headers })).json();
  const user = await (await api.post(`${API}/api/v1/users`, { headers, data: { username, temporary_password: "Temp-QA-pass-12345" } })).json();
  const role_id = roles.find((r: { key: string }) => r.key === "admin").id;
  expect((await api.post(`${API}/api/v1/users/${user.id}/roles`, { headers, data: { role_id, branch_id: null } })).ok()).toBe(true);
  const login = async (password: string) => (await (await api.post(`${API}/api/v1/auth/login`, { data: { username, password } })).json()).access_token as string;
  const first = await login("Temp-QA-pass-12345");
  expect((await api.post(`${API}/api/v1/auth/change-password`, { headers: { Authorization: `Bearer ${first}` }, data: { current_password: "Temp-QA-pass-12345", new_password: OFFICE_PW } })).ok()).toBe(true);
  return { username, token: await login(OFFICE_PW) };
}

async function signIn(page: Page, username: string) {
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(OFFICE_PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

const found = async (q: string) => (await (await api.get(`${API}/api/v1/students?q=${encodeURIComponent(q)}&page_size=1`, { headers })).json()).total as number;
const choose = async (page: Page, file: { name: string; mimeType: string; buffer: Buffer }) => {
  await page.getByLabel("CSV file").setInputFiles(file);
  await page.getByRole("button", { name: "Upload and check" }).click();
};
const openImport = /\/admin\/students\/import\/[0-9a-f-]{36}$/;
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const importButton = (page: Page) => page.getByRole("button", { name: /^Import students:/ });
const yes = (page: Page) => page.getByRole("button", { name: /^Yes, import now/ });

test("as Excel saves it: semicolons, D/M/YYYY dates, blank rows, Urdu names", async ({ page }) => {
  const who = await office();
  await signIn(page, who.username);
  await page.goto("/admin/students/import");
  await choose(page, csv("semi.csv", [line({ first: "Semi" })], ";"));
  await expect(page.getByText("The column names are wrong. Use the template. Missing:", { exact: false })).toBeVisible({ timeout: 20_000 });

  await choose(page, csv("excel.csv", [line({ first: "زینب", dob: "5/3/2015" }), line({ first: "Short", dob: "25/03/15" }), line({ first: "فاطمہ", dob: "05/03/2015" }), ",,,,,,,,,,,,,,", ",,,,,,,,,,,,,,"]));
  await expect(page).toHaveURL(openImport, { timeout: 20_000 });
  await expect(page.getByText("Will be imported: 1.", { exact: false })).toBeVisible();
  await expect(page.locator("li[data-row]")).toHaveCount(3);
  await expect(page.locator('li[data-row="2"]')).toContainText("زینب");
  await expect(page.locator('li[data-row="2"]')).toContainText("Use a real date as 2015-03-25 or 25/03/2015.");
  await expect(page.locator('li[data-row="3"]')).toContainText("In your file: 25/03/15");
  await noSideScroll(page);
});

test("the line drops on upload and on discard; an expired or ended sign-in at each step", async ({ page, context }) => {
  const who = await office();
  await signIn(page, who.username);
  await page.goto("/admin/students/import");
  const file = csv("drop.csv", [line({ first: "Drop" }), line({ first: "Bad", klass: "Nowhere" })]);
  await context.setOffline(true);
  await choose(page, file);
  await expect(page.getByText("We could not send the file. Check your connection and try again.")).toBeVisible();
  await context.setOffline(false);

  // The short sign-in ran out on an open page: each step still works.
  await context.clearCookies({ name: "fss_at" });
  await choose(page, file);
  await expect(page).toHaveURL(openImport, { timeout: 20_000 });
  await context.clearCookies({ name: "fss_at" });
  const [errors] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download the error rows (CSV)" }).click()]);
  expect(errors.suggestedFilename()).toBe("students-errors.csv");
  expect(readFileSync(await errors.path(), "utf8")).toContain("Nowhere");

  await context.setOffline(true);
  await page.getByRole("button", { name: "Discard this upload" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.locator("main").getByRole("alert").first()).toBeVisible();
  await expect(page).toHaveURL(openImport);
  await context.setOffline(false);

  // Signed out altogether: pressing Import imports nothing and shows the sign-in.
  await importButton(page).click();
  await context.clearCookies({ name: /fss_(at|rt)/ });
  await yes(page).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await found(`Drop ${RUN}`)).toBe(0);

  // and the same upload is still there afterwards
  await signIn(page, who.username);
  await page.goto("/admin/students/import");
  await page.getByRole("link", { name: "Continue" }).first().click();
  await importButton(page).click();
  await context.clearCookies({ name: "fss_at" });
  await yes(page).click();
  await expect(page.getByRole("heading", { name: "Students imported: 1" })).toBeVisible({ timeout: 30_000 });
});

test("two tabs: the older one cannot import what was replaced", async ({ page, context }) => {
  const who = await office();
  await signIn(page, who.username);
  await page.goto("/admin/students/import");
  await choose(page, csv("first.csv", [line({ first: "Older" })]));
  await expect(page).toHaveURL(openImport, { timeout: 20_000 });
  const second = await context.newPage();
  await second.goto("/admin/students/import");
  await choose(second, csv("second.csv", [line({ first: "Newer" })]));
  await expect(second).toHaveURL(openImport, { timeout: 20_000 });
  await importButton(page).click();
  await yes(page).click();
  await expect(page.getByText(/already closed|upload is closed/i).first()).toBeVisible({ timeout: 30_000 });
  expect(await found(`Older ${RUN}`)).toBe(0);
  await noSideScroll(page);
});

test("429: eight requests of one user under way, shown on the page", async ({ page }) => {
  const who = await office();
  await signIn(page, who.username);
  await page.goto("/admin/students/import");
  await choose(page, csv("busy.csv", [line({ first: "Queue" })]));
  await expect(page).toHaveURL(openImport, { timeout: 20_000 });
  const url = page.url();
  const target = new URL(`${API}/api/v1/students/imports?branch_id=${branch}&session_id=${session}`);
  const held: ClientRequest[] = [];
  for (let i = 0; i < 8; i++) {
    const r = httpRequest(target, { method: "POST", headers: { "X-Tenant": S, Authorization: `Bearer ${who.token}`, "Content-Type": "text/csv", "Content-Length": "1000" } });
    r.on("error", () => {});
    r.on("response", (res) => res.resume());
    r.write("a"); // the rest never arrives
    held.push(r);
  }
  try {
    await new Promise((done) => setTimeout(done, 1000));
    await page.goto(url);
    await expect(page.getByText("Too many import requests at once. Wait for the others to finish, then try again.")).toBeVisible({ timeout: 20_000 });
    await noSideScroll(page);
  } finally {
    held.forEach((r) => r.destroy());
  }
  await new Promise((done) => setTimeout(done, 1000));
  await page.getByRole("link", { name: /try again/i }).click();
  await expect(importButton(page)).toBeVisible();
});

test("503: the queue is full when Import is pressed; nothing is imported and it can be pressed again", async ({ page }) => {
  const db = process.env.QA_PSQL;
  test.skip(!db, "needs QA_PSQL=<database container>");
  const who = await office();
  await signIn(page, who.username);
  await page.goto("/admin/students/import");
  await choose(page, csv("full.csv", [line({ first: "Waiting" })]));
  await expect(page).toHaveURL(openImport, { timeout: 20_000 });
  // two other users' imports (all the turns of one process), held in the middle of running by a table lock
  const others = [];
  for (let i = 0; i < 2; i++) {
    const other = await office();
    const auth = { Authorization: `Bearer ${other.token}` };
    const up = await (await api.post(`${API}/api/v1/students/imports?branch_id=${branch}&session_id=${session}`, { headers: { ...auth, "Content-Type": "text/csv" }, data: csv("o.csv", [line({ first: `Other${i}` })]).buffer })).json();
    others.push({ auth, id: up.id as string, token: up.token as string });
  }
  await importButton(page).click();
  const lock = new Promise<void>((done) => execFile("docker", ["exec", db!, "psql", "-U", "postgres", "-d", "fss", "-c", "BEGIN; LOCK TABLE student_imports IN EXCLUSIVE MODE; SELECT pg_sleep(45); COMMIT;"], () => done()));
  await new Promise((done) => setTimeout(done, 2000));
  const running = others.map((o) => api.post(`${API}/api/v1/students/imports/${o.id}/run`, { headers: o.auth, data: { token: o.token }, timeout: 90_000 }));
  await new Promise((done) => setTimeout(done, 1000));
  await yes(page).click();
  await expect(page.getByText("The import is busy, so this try did not start and imported nothing.", { exact: false })).toBeVisible({ timeout: 45_000 });
  await noSideScroll(page);
  await lock;
  expect((await Promise.all(running)).map((r) => r.status())).toEqual([200, 200]);
  expect(await found(`Waiting ${RUN}`)).toBe(0);
  await yes(page).click();
  await expect(page.getByRole("heading", { name: "Students imported: 1" })).toBeVisible({ timeout: 30_000 });
});

test("2,000 rows on a phone: check, filter, decide, import, while another tab keeps working", async ({ page, context }) => {
  const who = await office();
  await signIn(page, who.username);
  // one of the 2,000 is already in the school
  expect((await api.post(`${API}/api/v1/students`, { headers, data: { first_name: "Pupil7", last_name: RUN, dob: "2015-03-25", guardians: [{ first_name: "G", relation: "father" }] } })).ok()).toBe(true);
  const rows = Array.from({ length: 2000 }, (_, i) => line({ first: `Pupil${i}`, klass: i >= 1900 ? "Nowhere" : CLASS, gender: "male" }));
  await page.goto("/admin/students/import");
  let started = Date.now();
  await choose(page, csv("big.csv", rows));
  await expect(page).toHaveURL(openImport, { timeout: 90_000 });
  await expect(page.getByText(/Will be imported: 1,?899\. Still to decide: 1\. Skipped: 0/)).toBeVisible({ timeout: 30_000 });
  console.log(`2000 rows: upload and check on screen in ${Date.now() - started} ms`);
  await noSideScroll(page);
  await page.getByRole("button", { name: /^Errors \(100\)$/ }).click();
  await expect(page.locator("li[data-row]")).toHaveCount(25);
  await page.getByRole("button", { name: "To decide (1)" }).click();
  started = Date.now();
  await page.getByLabel("Skip it").check();
  await expect(page.getByRole("button", { name: /^Import students: 1,?899$/ })).toBeEnabled({ timeout: 30_000 });
  console.log(`2000 rows: one choice saved in ${Date.now() - started} ms`);
  await importButton(page).click();
  started = Date.now();
  await yes(page).click();
  const second = await context.newPage();
  const other = Date.now();
  await second.goto("/admin/students");
  await expect(second.getByRole("link", { name: "Import from a file" })).toBeVisible({ timeout: 30_000 });
  console.log(`another page opened in ${Date.now() - other} ms while importing`);
  await expect(page.getByRole("heading", { name: /^Students imported: 1,?899$/ })).toBeVisible({ timeout: 120_000 });
  console.log(`2000 rows: imported in ${Date.now() - started} ms`);
  await noSideScroll(page);
});
