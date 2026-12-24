import { expect, test, type Page } from "@playwright/test";

// M2 academics core: admin sees students/classes/staff from the real API, adds a student with a guardian,
// then a sibling in the same family; a teacher can look but not change. Runs at 360px (phone first).
// Writes only in city-grammar (al-noor is the demo school and is only read).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const RUN = Date.now().toString(36);
const FIRST = `Zara${RUN}`;
const SIBLING = `Zain${RUN}`;
const S = "city-grammar";
const CLASS = `M2 ${RUN}`;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

// The section the new students go into.
test.beforeAll(async ({ playwright }) => {
  const r = await playwright.request.newContext({ extraHTTPHeaders: { "X-Tenant": S } });
  const token = (await (await r.post(`${API}/api/v1/auth/login`, { data: { username: "admin", password: PW } })).json()).access_token;
  const headers = { Authorization: `Bearer ${token}` };
  const branches = await (await r.get(`${API}/api/v1/branches`, { headers })).json();
  const branch_id = branches.find((b: { is_main: boolean }) => b.is_main).id;
  const klass = await (await r.post(`${API}/api/v1/students/classes`, { headers, data: { name: CLASS, level_order: 1, branch_id } })).json();
  expect((await r.post(`${API}/api/v1/students/sections`, { headers, data: { name: "A", class_id: klass.id } })).ok()).toBe(true);
  await r.dispose();
});

async function signIn(page: Page, username: string, password = PW, school = S) {
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

test("admin sees the seeded students, classes and staff", async ({ page }) => {
  await signIn(page, "admin", PW, "al-noor");
  await page.goto("/admin/students");
  await expect(page.getByRole("heading", { name: "Students", exact: true })).toBeVisible();
  await expect(page.getByText(/Showing \d+ of \d+ students/)).toBeVisible();
  expect(await page.locator("ul.md\\:hidden li").count()).toBeGreaterThan(5);
  // 360px: no sideways scroll
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.goto("/admin/academics");
  await expect(page.getByRole("heading", { name: "Classes and subjects", exact: true })).toBeVisible();
  await expect(page.getByText("Grade 5 - A").first()).toBeVisible();
  await expect(page.getByLabel("Class teacher").first()).toHaveValue(/.+/);
  await expect(page.getByRole("option", { name: "Nadia Iqbal" }).first()).toBeAttached();

  await page.goto("/admin/staff");
  await expect(page.getByText("Nadia Iqbal")).toBeVisible();
});

test("admin searches, then adds a student with a guardian into Grade 5 - A", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/admin/students?q=zzzz-nobody");
  await expect(page.getByText("No student matches your search.")).toBeVisible();

  await page.goto("/admin/students/new");
  await page.getByRole("button", { name: "Add student" }).click(); // empty form
  await expect(page.getByText("Enter the first name")).toBeVisible();
  await expect(page.getByText("Add at least one guardian, or pick an existing family")).toBeVisible();

  await page.getByLabel("First name").fill(FIRST);
  await page.getByLabel("Last name").fill("Qureshi");
  await page.getByLabel("Class and section").selectOption({ label: `${CLASS} - A` });
  await page.getByLabel("Guardian name", { exact: true }).fill("Tariq Qureshi");
  await page.getByLabel("Phone").first().fill("0321 5551234");
  await page.getByRole("button", { name: "Add student" }).click();

  await expect(page.getByRole("heading", { name: `${FIRST} Qureshi` })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(`${CLASS} - A`, { exact: false }).first()).toBeVisible();
  await expect(page.getByText("Tariq Qureshi")).toBeVisible();
  await expect(page.getByText("STU-", { exact: false }).first()).toBeVisible(); // auto admission number

  await page.goto(`/admin/students?q=${FIRST}`);
  await expect(page.getByText(`${FIRST} Qureshi`).first()).toBeVisible();
});

test("admin adds a sibling that shares the family", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto(`/admin/students?q=${FIRST}`);
  await page.getByText(`${FIRST} Qureshi`).first().click();
  await page.getByRole("link", { name: "Add a brother or sister" }).click();
  await expect(page.getByText(/Adding a brother or sister to family/)).toBeVisible();
  await page.getByLabel("First name").fill(SIBLING);
  await page.getByLabel("Last name").fill("Qureshi");
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: `${SIBLING} Qureshi` })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("link", { name: new RegExp(FIRST) })).toBeVisible(); // listed as sibling
  await expect(page.getByText("Tariq Qureshi")).toBeVisible(); // family guardian
});

test("a teacher can look at students but not add them", async ({ page, request }) => {
  // A fresh teacher login (the seeded one must change its password first, which other specs rely on).
  const H = { "X-Tenant": S };
  const TEACHER = `qa-teacher-${RUN}`;
  const TEACHER_PW = "Teacher-QA-pass-77!";
  const adminTok = (await (await request.post(`${API}/api/v1/auth/login`, { headers: H, data: { username: "admin", password: PW } })).json()).access_token;
  const auth = { ...H, Authorization: `Bearer ${adminTok}` };
  const roles = await (await request.get(`${API}/api/v1/roles`, { headers: auth })).json();
  const user = await (await request.post(`${API}/api/v1/users`, { headers: auth, data: { username: TEACHER, temporary_password: "Temp-QA-pass-12345" } })).json();
  const roleId = roles.find((r: { key: string }) => r.key === "teacher").id;
  expect((await request.post(`${API}/api/v1/users/${user.id}/roles`, { headers: auth, data: { role_id: roleId, branch_id: null } })).ok()).toBe(true);
  const first = await (await request.post(`${API}/api/v1/auth/login`, { headers: H, data: { username: TEACHER, password: "Temp-QA-pass-12345" } })).json();
  const changed = await request.post(`${API}/api/v1/auth/change-password`, { headers: { ...H, Authorization: `Bearer ${first.access_token}` }, data: { current_password: "Temp-QA-pass-12345", new_password: TEACHER_PW } });
  expect(changed.ok()).toBe(true);

  await signIn(page, TEACHER, TEACHER_PW);
  await page.goto("/admin/students");
  await expect(page.getByText(/Showing \d+ of \d+ students/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Add student" })).toHaveCount(0);
  await page.goto("/admin/students/new");
  await expect(page.getByText("No access").first()).toBeVisible();

  const tok = (await (await request.post(`${API}/api/v1/auth/login`, { headers: H, data: { username: TEACHER, password: TEACHER_PW } })).json()).access_token;
  const denied = await request.post(`${API}/api/v1/students`, { headers: { ...H, Authorization: `Bearer ${tok}` }, data: { first_name: "X", guardians: [{ first_name: "Y", relation: "father" }] } });
  expect(denied.status()).toBe(403);
});
