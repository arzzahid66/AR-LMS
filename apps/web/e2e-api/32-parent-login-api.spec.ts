import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

// Parent logins (M2): the office creates and manages them; the parent sees only their own linked children.
// Turns the parent_portal flag off and on again with QA_PSQL, and adds people to city-grammar: run on a
// throwaway database. QA_PSQL = a psql command that may write feature_flag_tenants.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const OWN = "Parent-own-pass-77!";

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 120_000 });

let api: APIRequestContext;
let headers: Record<string, string>;
let first = { id: "", family_id: "" };
let sibling = "";
let father = "";
const username = `p-${RUN}`;
let temporary = "";

const get = async (path: string) => (await api.get(`${API}/api/v1${path}`, { headers })).json();
const post = async (path: string, data: unknown) => {
  const res = await api.post(`${API}/api/v1${path}`, { headers, data });
  expect(res.ok(), `${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
};
const sql = (statement: string) => execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, { input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}` }).toString();
const flag = (on: boolean) =>
  sql(
    on
      ? `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT id, 'parent_portal' FROM tenants WHERE slug = '${S}' ON CONFLICT DO NOTHING;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'parent_portal' AND tenant_id = (SELECT id FROM tenants WHERE slug = '${S}');`,
  );

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext({ extraHTTPHeaders: { "X-Tenant": S } });
  const login = await (await api.post(`${API}/api/v1/auth/login`, { data: { username: "admin", password: PW } })).json();
  headers = { Authorization: `Bearer ${login.access_token}` };
  flag(true);
  const branch = (await get("/branches")).find((b: { is_main: boolean }) => b.is_main).id;
  const cls = await post("/students/classes", { name: `Grade ${RUN}`, level_order: 1, branch_id: branch });
  const section = (await post("/students/sections", { name: "A", class_id: cls.id })).id;
  const a = await post("/students", { first_name: "Amna", last_name: RUN, section_id: section, guardians: [{ first_name: "Faisal", last_name: RUN, relation: "father" }] });
  first = { id: a.id, family_id: a.family.id };
  father = a.guardians[0].id;
  // A brother in the same family whom the father is not linked to (as old or imported records can be).
  const b = await post("/students", { first_name: "Bilal", last_name: RUN, section_id: section, family_id: a.family.id, guardians: [{ first_name: "Sana", last_name: RUN, relation: "mother" }] });
  sibling = b.id;
  sql(`DELETE FROM student_guardians WHERE student_id = '${sibling}' AND guardian_id = '${father}';`);
});

test.afterAll(async () => {
  flag(true);
  await api.dispose();
});

async function signIn(page: Page, user: string, password: string) {
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(user);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function office(browser: Browser, user = "admin") {
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  await signIn(page, user, PW);
  await expect(page).toHaveURL(/\/home$/);
  await page.goto(`/admin/students/${first.id}`);
  return page;
}

const panel = (page: Page) => page.getByRole("group", { name: `Parent app login of Faisal ${RUN}` });
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
/** Everything the browser keeps: the password must be in none of it. */
const kept = (page: Page) => page.evaluate(async () => JSON.stringify([location.href, { ...localStorage }, { ...sessionStorage }, document.cookie, await caches.keys()]));

test("the office creates a login, shown once", async ({ browser }) => {
  const page = await office(browser);
  const box = panel(page);
  await expect(box.getByText("No login")).toBeVisible();
  const field = box.getByLabel("Username for this parent");
  await expect(field).not.toHaveValue("");

  await field.fill("admin");
  await box.getByRole("button", { name: "Create login" }).click();
  await expect(box.getByRole("alert")).toContainText("already used");
  await expect(field).not.toHaveValue("admin"); // the server's new suggestion

  await field.fill("two words");
  await box.getByRole("button", { name: "Create login" }).click();
  await expect(box.getByRole("alert")).toContainText("Use letters");

  await field.fill(username);
  await box.getByRole("button", { name: "Create login" }).click();
  await expect(box.getByTestId("issued")).toBeVisible();
  temporary = (await box.getByTestId("temp-password").innerText()).trim();
  expect(temporary).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i);
  await noSideScroll(page);
  expect(await kept(page)).not.toContain(temporary);

  await box.getByRole("button", { name: "Copy" }).click();
  await expect(box.getByText("Copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(temporary);

  await page.evaluate(() => (window.print = () => {}));
  await box.getByRole("button", { name: "Print slip" }).click();
  const slip = page.locator("body > .print-slip");
  await expect(slip).toBeHidden();
  await page.emulateMedia({ media: "print" });
  await expect(slip).toBeVisible();
  for (const text of ["City Grammar", username, temporary, "choose your own password", "Valid until", new URL(page.url()).host]) await expect(slip).toContainText(text);
  await expect(page.locator("header").first()).toBeHidden();
  await page.emulateMedia({ media: "screen" });

  // Leaving asks first.
  const asked: string[] = [];
  page.once("dialog", (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  await page.locator("main").getByRole("link", { name: "Students" }).first().click();
  expect(asked).toEqual(["The password is not shown again. Leave this page?"]);
  await expect(box.getByTestId("temp-password")).toHaveText(temporary);

  // Browser Back asks as well, and "no" keeps the password on screen.
  page.once("dialog", (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  await page.goBack();
  await expect.poll(() => asked.length).toBe(2);
  await expect(box.getByTestId("temp-password")).toHaveText(temporary);

  await box.getByRole("button", { name: "Done" }).click();
  await box.getByRole("button", { name: "Yes, hide it" }).click();
  await expect(box.getByTestId("issued")).toHaveCount(0);
  await expect(slip).toHaveCount(0);
  // Nothing extra in the history: one Back is where the office came from.
  await page.goBack();
  await expect(page).toHaveURL(/\/home$/);
  await page.goto(`/admin/students/${first.id}`);
  await expect(panel(page).getByText("Has not chosen a password yet", { exact: false })).toBeVisible();
  expect(await page.content()).not.toContain(temporary);

  // The brother is not linked until the office says so.
  await expect(panel(page).getByText(`This guardian is not linked to: Bilal ${RUN}.`, { exact: false })).toBeVisible();
  await panel(page).getByRole("button", { name: `Link Bilal ${RUN}` }).click();
  await expect(panel(page).getByText(`Link Faisal ${RUN} to Bilal ${RUN}?`, { exact: false })).toBeVisible();
  await noSideScroll(page);
  await panel(page).getByRole("button", { name: "Yes, link" }).click();
  await expect(panel(page).getByText("not linked to", { exact: false })).toHaveCount(0);
  await expect(panel(page).getByText(`Can see: Amna ${RUN}, Bilal ${RUN}`)).toBeVisible();
  await page.context().close();
});

test("the parent signs in, chooses a password and sees only their children", async ({ page }) => {
  await signIn(page, username, temporary);
  await expect(page).toHaveURL(/\/change-password/);
  await page.getByLabel("Current password").fill(temporary);
  await page.getByLabel("New password", { exact: true }).fill(OWN);
  await page.getByLabel("Repeat new password").fill(OWN);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page).toHaveURL(/\/parent$/);

  const card = page.getByTestId("child-card");
  await expect(card).toContainText(`Amna ${RUN}`);
  await expect(card).toContainText(`Grade ${RUN} - A`);
  await page.getByRole("button", { name: `Bilal ${RUN}` }).click();
  await expect(card).toContainText(`Bilal ${RUN}`);
  expect(new URL(page.url()).search).toBe("");
  await noSideScroll(page);
  for (const name of ["Fees", "Attendance"]) await expect(page.getByRole("link", { name })).toHaveCount(0);
  for (const path of ["/parent/fees", "/parent/attendance"]) {
    await page.goto(path);
    await expect(page.getByTestId("child-card")).toHaveCount(0);
  }

  for (const path of ["/home", "/admin/settings", "/admin/students", `/admin/students/${first.id}`, "/teacher"]) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/parent$/);
  }

  // A child who has left still shows, with the status.
  expect((await api.put(`${API}/api/v1/students/${sibling}/status`, { headers, data: { status: "alumni" } })).ok()).toBe(true);
  await page.goto("/parent");
  await page.getByRole("button", { name: `Bilal ${RUN}` }).click();
  await expect(card).toContainText("Your child has left this school.");

  await page.getByRole("link", { name: "More" }).first().click();
  await expect(page.getByRole("link", { name: "Change password" })).toBeVisible();
  await noSideScroll(page);
  await page.locator("main").getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goBack();
  await page.reload();
  await expect(page.getByTestId("child-card")).toHaveCount(0);
  await page.goto("/parent");
  await expect(page).toHaveURL(/\/login/);
});

test("another branch, removing a guardian, and the admission warning", async ({ browser, page }) => {
  // A third child of the family in a second branch, and an admin of the main branch only.
  const branches = await get("/branches");
  const main = branches.find((b: { is_main: boolean }) => b.is_main).id;
  const other = branches.find((b: { is_main: boolean }) => !b.is_main)?.id ?? (await post("/branches", { name: `Branch ${RUN}`, address: "Second road" })).id;
  await post("/students", { first_name: "Chand", last_name: RUN, branch_id: other, family_id: first.family_id, guardians: [] });

  const name = `adm-${RUN}`;
  const user = await post("/users", { username: name, temporary_password: "Temp-QA-pass-12345" });
  const role = (await get("/roles")).find((r: { key: string }) => r.key === "admin").id;
  await post(`/users/${user.id}/roles`, { role_id: role, branch_id: main });
  const token = async (password: string) => (await (await api.post(`${API}/api/v1/auth/login`, { data: { username: name, password } })).json()).access_token as string;
  const change = { current_password: "Temp-QA-pass-12345", new_password: PW };
  expect((await api.post(`${API}/api/v1/auth/change-password`, { headers: { Authorization: `Bearer ${await token("Temp-QA-pass-12345")}` }, data: change })).ok()).toBe(true);

  const branch = await office(browser, name);
  const limited = panel(branch);
  await expect(limited.getByText("Ask the head office.", { exact: false })).toBeVisible();
  await expect(limited.getByRole("button", { name: "New password" })).toBeDisabled();
  await expect(limited.getByRole("button", { name: "Disable login" })).toBeEnabled();
  await noSideScroll(branch);
  await branch.context().close();

  const staff = await office(browser);
  await expect(panel(staff).getByRole("button", { name: "New password" })).toBeEnabled();

  await staff.goto(`/admin/students/new?family=${first.family_id}&fno=${(await get(`/students/${first.id}`)).family.family_no}`);
  await expect(staff.getByRole("note")).toHaveText("A parent in this family uses the parent app. They will see this new child.");
  await noSideScroll(staff);

  await staff.goto(`/admin/students/${sibling}`);
  // The mother is Bilal's main contact: the confirm says who takes over, and nothing about an app she does not use.
  await staff.getByRole("button", { name: `Remove Sana ${RUN} from this student` }).click();
  await expect(staff.getByText("becomes the main contact", { exact: false })).toBeVisible();
  await expect(staff.getByText("will stop seeing", { exact: false })).toHaveCount(0);
  await staff.getByRole("button", { name: "Cancel" }).click();
  await staff.getByRole("button", { name: `Remove Faisal ${RUN} from this student` }).click();
  await expect(staff.getByText(`This parent will stop seeing Bilal ${RUN} in the parent app.`, { exact: false })).toBeVisible();
  await noSideScroll(staff);
  await staff.getByRole("button", { name: "Yes, remove" }).click();
  await expect(panel(staff)).toHaveCount(0);
  // One guardian left: no remove button.
  await expect(staff.getByRole("button", { name: "from this student" })).toHaveCount(0);
  await staff.context().close();

  await signIn(page, username, OWN);
  await expect(page).toHaveURL(/\/parent$/);
  await expect(page.getByRole("button", { name: `Chand ${RUN}` })).toBeVisible();
  await expect(page.getByRole("button", { name: `Bilal ${RUN}` })).toHaveCount(0);
});

test("disable, enable, new password, view only and flag off", async ({ browser, page }) => {
  await signIn(page, username, OWN);
  await expect(page).toHaveURL(/\/parent$/);

  const staff = await office(browser);
  const box = panel(staff);
  await box.getByRole("button", { name: "Disable login" }).click();
  await box.getByRole("button", { name: "Yes, disable" }).click();
  await expect(box.getByText("Disabled", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/login/);
  await box.getByRole("button", { name: "Enable login" }).click();
  await expect(box.getByText("Active", { exact: true })).toBeVisible();

  await box.getByRole("button", { name: "New password" }).click();
  await box.getByRole("button", { name: "Yes, make a new password" }).click();
  const next = (await box.getByTestId("temp-password").innerText()).trim();
  expect(next).not.toBe(temporary);

  const viewer = await office(browser, "accountant");
  await expect(panel(viewer).getByText("Active", { exact: true })).toBeVisible();
  await expect(panel(viewer).getByRole("button")).toHaveCount(0);
  await expect(panel(viewer)).not.toContainText(username);
  await viewer.context().close();

  // A parent who is also a teacher works in the office app.
  const user = (await get("/users")).find((u: { username: string }) => u.username === username);
  const teacher = (await get("/roles")).find((r: { key: string }) => r.key === "teacher").id;

  flag(false);
  await staff.reload();
  await expect(staff.getByRole("heading", { name: `Amna ${RUN}` })).toBeVisible();
  await expect(staff.getByText("Parent app login")).toHaveCount(0);
  await signIn(page, username, next);
  await expect(page).toHaveURL(/\/change-password/);
  await page.getByLabel("Current password").fill(next);
  await page.getByLabel("New password", { exact: true }).fill(`${OWN}2`);
  await page.getByLabel("Repeat new password").fill(`${OWN}2`);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("Parent app is not available")).toBeVisible();
  await expect(page.getByTestId("child-card")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "More" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out" }).first()).toBeVisible();
  await noSideScroll(page);
  flag(true);

  await post(`/users/${user.id}/roles`, { role_id: teacher, branch_id: null });
  await page.goto("/parent");
  await expect(page).toHaveURL(/\/home$/);
  await staff.reload();
  await expect(panel(staff).getByText("This account has other roles", { exact: false })).toBeVisible();
  await expect(panel(staff).getByRole("button", { name: "New password" })).toHaveCount(0);
  await staff.context().close();
});
