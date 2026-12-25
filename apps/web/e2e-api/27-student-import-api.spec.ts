import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M2 student CSV import, at 360px: template, upload, the check, a duplicate decision (with the connection
// lost), import (double tap), the same file again, data changing under the check, and a user without the
// right. Writes only in city-grammar, a handful of rows per run.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const RUN = Date.now().toString(36);
const S = "city-grammar";
const CLASS = `Imp ${RUN}`;
// Uploads are limited per user (20 an hour): every run signs in as a new office user of its own.
const OFFICE = `qa-office-${RUN}`;
const OFFICE_PW = "Office-QA-pass-77!";
const CNIC = `35202-${String(Date.now()).slice(-7)}-1`;
const HEADER = "admission_no,first_name,last_name,gender,date_of_birth,admitted_on,class,section,roll_no,guardian_name,relation,phone,cnic,family_no,address";

type Line = { adm?: string; first: string; last?: string; dob?: string; klass?: string; guardian?: string; phone?: string; cnic?: string };
const line = (l: Line) =>
  [l.adm ?? "", l.first, l.last ?? RUN, "female", l.dob ?? "2015-03-25", "", l.klass ?? CLASS, "A", "", l.guardian ?? "Imran Malik", "father", l.phone ?? "", l.cnic ?? "", "", ""].join(",");
const csv = (name: string, lines: string[]) => ({ name, mimeType: "text/csv", buffer: Buffer.from(`${[HEADER, ...lines].join("\r\n")}\r\n`) });

const GOOD = csv("students.csv", [
  line({ first: "Amna", cnic: CNIC }),
  line({ first: "Bilal", cnic: CNIC, dob: "24/08/2016" }),
  line({ first: "Old", dob: "2014-01-02" }), // same name and date of birth as a student already there
  line({ first: "Wrong", klass: "No Such Class" }),
]);

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial", timeout: 120_000 });

let api: APIRequestContext;
let headers: Record<string, string>;

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext({ extraHTTPHeaders: { "X-Tenant": S } });
  const login = await (await api.post(`${API}/api/v1/auth/login`, { data: { username: "admin", password: PW } })).json();
  headers = { Authorization: `Bearer ${login.access_token}` };
  const branches = await (await api.get(`${API}/api/v1/branches`, { headers })).json();
  const branch_id = branches.find((b: { is_main: boolean }) => b.is_main).id;
  const klass = await (await api.post(`${API}/api/v1/students/classes`, { headers, data: { name: CLASS, level_order: 1, branch_id } })).json();
  expect((await api.post(`${API}/api/v1/students/sections`, { headers, data: { name: "A", class_id: klass.id } })).ok()).toBe(true);
  await addStudent({ first_name: "Old", last_name: RUN, dob: "2014-01-02" });
  await addUser(OFFICE, OFFICE_PW, "admin");
});

async function addUser(username: string, password: string, role: "admin" | "teacher") {
  const roles = await (await api.get(`${API}/api/v1/roles`, { headers })).json();
  const user = await (await api.post(`${API}/api/v1/users`, { headers, data: { username, temporary_password: "Temp-QA-pass-12345" } })).json();
  const role_id = roles.find((r: { key: string }) => r.key === role).id;
  expect((await api.post(`${API}/api/v1/users/${user.id}/roles`, { headers, data: { role_id, branch_id: null } })).ok()).toBe(true);
  const first = await (await api.post(`${API}/api/v1/auth/login`, { data: { username, password: "Temp-QA-pass-12345" } })).json();
  const changed = await api.post(`${API}/api/v1/auth/change-password`, { headers: { Authorization: `Bearer ${first.access_token}` }, data: { current_password: "Temp-QA-pass-12345", new_password: password } });
  expect(changed.ok()).toBe(true);
}

test.afterAll(async () => {
  await api.dispose();
});

async function addStudent(data: Record<string, unknown>) {
  const guardians = [{ first_name: "Guardian", relation: "father" }];
  expect((await api.post(`${API}/api/v1/students`, { headers, data: { ...data, guardians } })).ok()).toBe(true);
}

const found = async () => (await (await api.get(`${API}/api/v1/students?q=${RUN}&page_size=50`, { headers })).json()).total as number;

async function signIn(page: Page, username = OFFICE, password = OFFICE_PW) {
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const upload = async (page: Page, file: { name: string; mimeType: string; buffer: Buffer }) => {
  await page.getByLabel("CSV file").setInputFiles(file);
  await page.getByRole("button", { name: "Upload and check" }).click();
};
const row = (page: Page, n: number) => page.locator(`li[data-row="${n}"]`);

test("template, and files that are refused", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/students");
  await page.getByRole("link", { name: "Import from a file" }).click();
  await expect(page.getByRole("heading", { name: "Import students" })).toBeVisible();
  await expect(page.getByText(/Keep the dashes in phone numbers and CNIC/)).toBeVisible();
  await noSideScroll(page);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download template" }).click()]);
  expect(download.suggestedFilename()).toBe("students-template.csv");
  expect(readFileSync(await download.path(), "utf8").replaceAll('"', "")).toContain(HEADER);

  await page.getByLabel("CSV file").setInputFiles({ name: "big.csv", mimeType: "text/csv", buffer: Buffer.alloc(2 * 1024 * 1024 + 1, "a") });
  await expect(page.getByText("The file is larger than 2 MB.", { exact: false })).toBeVisible();

  // 1.5 MB: more than a server action would take; it must reach the API, which refuses the columns.
  await upload(page, { name: "wide.csv", mimeType: "text/csv", buffer: Buffer.from(`name,age\n${"x".repeat(1_500_000)},1\n`) });
  await expect(page.getByText("The column names are wrong. Use the template. Missing:", { exact: false })).toBeVisible({ timeout: 20_000 });
});

test("check, errors, a duplicate decision, import once, and the same file again", async ({ page, context }) => {
  await signIn(page);
  await page.goto("/admin/students/import");
  await upload(page, GOOD);
  await expect(page).toHaveURL(/\/admin\/students\/import\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  const url = page.url();
  await expect(page.getByText("Will be imported: 2. Still to decide: 1. Skipped: 0.")).toBeVisible();
  await expect(row(page, 2)).toContainText("Same family as lines 3.");
  await expect(row(page, 4)).toContainText("Same name and date of birth");
  await expect(row(page, 5)).toContainText("class: There is no such class in this branch.");
  await noSideScroll(page);

  await page.getByRole("button", { name: "Errors (1)" }).click();
  await expect(page.locator("li[data-row]")).toHaveCount(1);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download the error rows (CSV)" }).click()]);
  expect(readFileSync(await download.path(), "utf8")).toContain("No Such Class");
  await page.getByRole("button", { name: "Duplicates (1)" }).click();
  await expect(page.locator("li[data-row]")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Import students: 2" })).toBeDisabled();
  await expect(page.getByText("Decide every possible duplicate first. Left: 1.")).toBeVisible();

  // The connection drops: the choice stays on screen and is saved when it is back.
  await context.setOffline(true);
  await row(page, 4).getByLabel("Import as a new student").check();
  await expect(page.getByText("Choices not saved yet: 1.", { exact: false })).toBeVisible();
  await expect(row(page, 4).getByLabel("Import as a new student")).toBeChecked();
  await expect(page.getByRole("button", { name: /^Import students:/ })).toBeDisabled();
  await context.setOffline(false);
  await expect(page.getByText("Choices not saved yet", { exact: false })).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Import students: 3" })).toBeEnabled();
  await page.reload();
  await expect(row(page, 4).getByLabel("Import as a new student")).toBeChecked();

  await page.getByRole("button", { name: "Import students: 3" }).click();
  await expect(page.getByText("New students: 3")).toBeVisible();
  await expect(page.getByText("New families: 2")).toBeVisible();
  await expect(page.getByText("Not imported: 1 with errors, 0 skipped")).toBeVisible();
  await noSideScroll(page);
  await page.getByRole("button", { name: "Yes, import now (3)" }).dblclick();
  await expect(page.getByRole("heading", { name: "Students imported: 3" })).toBeVisible({ timeout: 30_000 });
  expect(await found()).toBe(4); // the one that was there, and three
  await noSideScroll(page);
  await page.getByRole("link", { name: "See the students" }).click();
  await expect(page).toHaveURL(/\/admin\/students$/);

  await page.goto(url);
  await expect(page.getByRole("heading", { name: "Students imported: 3" })).toBeVisible();

  await page.goto("/admin/students/import");
  await upload(page, GOOD);
  await expect(page.getByText("This file has already been imported.", { exact: false })).toBeVisible({ timeout: 20_000 });
});

test("data changed since the check: nothing is imported; then continue and discard", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/students/import");
  await upload(page, csv("later.csv", [line({ first: "Late", adm: `IMP-${RUN}` }), line({ first: "Fine" })]));
  await expect(page.getByText("Will be imported: 2.", { exact: false })).toBeVisible({ timeout: 20_000 });
  const url = page.url();
  await addStudent({ first_name: "Taker", admission_no: `IMP-${RUN}` });
  const before = await found();
  await page.getByRole("button", { name: "Import students: 2" }).click();
  await page.getByRole("button", { name: "Yes, import now (2)" }).click();
  await expect(page.getByText("The school's records changed since the check", { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Lines that changed (1): 2")).toBeVisible();
  await expect(row(page, 2)).toContainText("already used in your school");
  expect(await found()).toBe(before);

  await page.goto("/admin/students/import");
  await page.getByRole("link", { name: "Continue" }).first().click();
  await expect(page).toHaveURL(url);
  await page.getByRole("button", { name: "Discard this upload" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page).toHaveURL(/\/admin\/students\/import$/);
  await page.goto(url);
  await expect(page.getByText("This upload is closed.", { exact: false })).toBeVisible();
});

test("another website, and a user without the right, cannot import", async ({ page }) => {
  const TEACHER = `qa-imp-${RUN}`;
  const TEACHER_PW = "Teacher-QA-pass-77!";
  await addUser(TEACHER, TEACHER_PW, "teacher");
  const [branch] = await (await api.get(`${API}/api/v1/branches`, { headers })).json();
  const [session] = await (await api.get(`${API}/api/v1/academic-sessions`, { headers })).json();
  const target = `/admin/students/import/upload?branch_id=${branch.id}&session_id=${session.id}`;
  const send = (extra: Record<string, string> = {}) => page.request.post(target, { headers: { "Content-Type": "text/csv", ...extra }, data: GOOD.buffer });

  await signIn(page);
  expect((await send({ "Sec-Fetch-Site": "same-site" })).status()).toBe(403);
  expect((await send({ Origin: "http://other.example" })).status()).toBe(403);
  expect((await send({ "Content-Type": "text/plain" })).status()).toBe(403);

  await page.context().clearCookies();
  await signIn(page, TEACHER, TEACHER_PW);
  await page.goto("/admin/students");
  await expect(page.getByRole("link", { name: "Import from a file" })).toHaveCount(0);
  await page.goto("/admin/students/import");
  await expect(page.getByText("No access").first()).toBeVisible();
  expect((await send()).status()).toBe(403);
  const template = await page.request.get("/admin/students/import/template", { maxRedirects: 0 });
  expect(template.status()).toBe(303);
});

// Every width, then a 360x640 phone with the line dropping around the Import button.
test("phone: all widths, and a lost connection while importing", async ({ page, context }) => {
  const shots = "../../docs/handoffs/screens/m2-import";
  const snap = async (name: string) => {
    if (process.env.SHOTS) await page.screenshot({ path: `${shots}/${name}.png` });
  };
  /** No side scroll and no target under 44px, at each width. */
  const widths = async (where: string) => {
    for (const [width, height] of [[360, 640], [390, 844], [768, 1024], [1280, 800]] as const) {
      await page.setViewportSize({ width, height });
      const found = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        small: [...document.querySelectorAll<HTMLElement>("main a[href],main button,main select,main input:not([type=radio]),main label:has(input[type=radio])")]
          .map((el) => [el.textContent?.trim().slice(0, 30), el.getBoundingClientRect()] as const)
          .filter(([, r]) => r.height > 0 && (r.height < 43.5 || r.width < 43.5))
          .map(([name, r]) => `${name} ${Math.round(r.width)}x${Math.round(r.height)}`),
      }));
      expect.soft(found, `${where} at ${width}`).toEqual({ overflow: 0, small: [] });
    }
    await page.setViewportSize({ width: 360, height: 640 });
  };
  const file = (tag: string) =>
    csv(`${tag}.csv`, [
      line({ first: `${tag}${RUN}-Muhammad-Abdul-Rehman`, last: `Siddiqui-Chaudhry-${RUN}`, phone: "0300-1234567" }),
      line({ first: `${tag}${RUN}-Sara`, phone: "0300-1234567" }),
      line({ first: "Wrong", klass: "No Such Class" }),
    ]);
  const toConfirm = async (tag: string) => {
    await page.goto("/admin/students/import");
    await upload(page, file(tag));
    await expect(row(page, 2)).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Import students: 2" }).click();
    return page.getByRole("button", { name: "Yes, import now (2)" });
  };
  const notice = page.locator("main").getByRole("alert").filter({ hasText: /Nothing can be imported twice|not imported yet/ });

  await signIn(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/admin/students/import");
  await expect(page.getByLabel("CSV file")).toBeVisible();
  await widths("upload page");
  await snap("upload-360");
  let yes = await toConfirm("Lost");
  await widths("result and confirm step");
  await yes.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await snap("confirm-360");

  // 1. No connection when the button is pressed: said on screen, and again when checking without a line.
  await context.setOffline(true);
  await yes.click();
  await expect(notice).toContainText("We do not know if the import finished");
  await expect(notice).toBeInViewport({ ratio: 1 });
  await snap("lost-360");
  const check = page.getByRole("button", { name: "Check what happened" });
  await check.click();
  await expect(notice).toContainText("Still no answer");
  await expect(notice).toBeInViewport({ ratio: 1 });
  await context.setOffline(false);
  await check.click();
  await expect(notice).toContainText("It was not imported yet");
  await expect(notice).toBeInViewport({ ratio: 1 });

  // 2. The import reaches the server and only the answer is lost.
  await page.getByRole("button", { name: "Import students: 2" }).click();
  await page.route("**/admin/students/import/*", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort("connectionreset");
  });
  await page.getByRole("button", { name: "Yes, import now (2)" }).click();
  await expect(notice).toContainText("We do not know if the import finished", { timeout: 30_000 });
  await page.unrouteAll();
  const before = await found();
  await check.click();
  const done = page.getByRole("heading", { name: "Students imported: 2" });
  await expect(done).toBeVisible();
  await widths("summary");
  await snap("summary-360");
  expect(await found()).toBe(before);
  await page.goto("/admin/students/import");
  await expect(page.getByLabel("CSV file")).toBeVisible();
  await widths("earlier uploads");
  yes = await toConfirm("Open");
  await page.goto("/admin/students/import");
  await expect(page.getByLabel("CSV file")).toBeVisible();
  await widths("earlier uploads with an open one");
  await snap("earlier-360");
  await page.getByRole("button", { name: "Discard this upload" }).first().click();
  await page.getByRole("button", { name: "Confirm" }).click();
});
