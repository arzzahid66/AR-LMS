import { execSync } from "node:child_process";
import { expect as baseExpect, test, type APIRequestContext, type Page, type Request } from "@playwright/test";

// Parent logins for a whole section (M2): the list, batches of 10, printed slips, expiry. Adds a class of
// families to city-grammar and toggles the parent_portal flag with QA_PSQL: run on a throwaway database.

const expect = baseExpect.configure({ timeout: 30_000 }); // one shared, busy machine
const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const URDU = "محمد عبدالرحمٰن قریشی صدیقی";
const LONG = `Muhammad-Abdul-Rehman-Siddiqui-Qureshi-Al-Hashmi-${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 150_000 });

let api: APIRequestContext;
let headers: Record<string, string>;
let section = "";
let sectionName = "";
const guardian: Record<string, string> = {};
let slip = { username: "", password: "" };

const get = async (path: string) => (await api.get(`${API}/api/v1${path}`, { headers })).json();
const post = async (path: string, data?: unknown) => {
  const res = await api.post(`${API}/api/v1${path}`, { headers, data });
  expect(res.ok(), `${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
};
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, { input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}` }).toString();
const flag = (on: boolean) =>
  sql(
    on
      ? `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT id, 'parent_portal' FROM tenants WHERE slug = '${S}' ON CONFLICT DO NOTHING;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'parent_portal' AND tenant_id = (SELECT id FROM tenants WHERE slug = '${S}');`,
  );

/** A family with one guardian and one child in the section (more children join the family). */
async function family(key: string, first: string, last: string, children = 1) {
  const a = await post("/students", { first_name: `Child${key}`, last_name: RUN, section_id: section, guardians: [{ first_name: first, last_name: last, relation: "father" }] });
  for (let i = 1; i < children; i++) await post("/students", { first_name: `Second${key}`, last_name: RUN, section_id: section, family_id: a.family.id, guardians: [] });
  guardian[key] = a.guardians[0].id;
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(150_000);
  api = await playwright.request.newContext({ extraHTTPHeaders: { "X-Tenant": S } });
  const login = await (await api.post(`${API}/api/v1/auth/login`, { data: { username: "admin", password: PW } })).json();
  headers = { Authorization: `Bearer ${login.access_token}` };
  flag(true);
  const branch = (await get("/branches")).find((b: { is_main: boolean }) => b.is_main).id;
  const cls = await post("/students/classes", { name: `Slips ${RUN}`, level_order: 1, branch_id: branch });
  section = (await post("/students/sections", { name: "A", class_id: cls.id })).id;
  sectionName = `Slips ${RUN} - A`;

  // 13 rows with no login (two batches), then one of each other state.
  await family("urdu", URDU, RUN);
  await family("long", LONG, LONG, 2);
  for (let i = 0; i < 11; i++) await family(`n${i}`, `New${String(i).padStart(2, "0")}`, RUN);
  await family("unused", "Unused", RUN);
  await family("used", "Used", RUN);
  await family("staff", "Staffer", RUN);

  await post(`/students/guardians/${guardian.unused}/login`, {});
  const used = await post(`/students/guardians/${guardian.used}/login`, {});
  const token = (await (await api.post(`${API}/api/v1/auth/login`, { data: { username: used.login.username, password: used.temporary_password } })).json()).access_token;
  expect((await api.post(`${API}/api/v1/auth/change-password`, { headers: { Authorization: `Bearer ${token}` }, data: { current_password: used.temporary_password, new_password: "Parent-own-pass-77!" } })).ok()).toBe(true);
  const staff = await post(`/students/guardians/${guardian.staff}/login`, {});
  const user = (await get("/users")).find((u: { username: string }) => u.username === staff.login.username);
  await post(`/users/${user.id}/roles`, { role_id: (await get("/roles")).find((r: { key: string }) => r.key === "teacher").id, branch_id: null });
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

async function openSection(page: Page, user = "admin") {
  await signIn(page, user, PW);
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/admin/students/parent-logins");
  await page.getByLabel("Class and section").selectOption({ label: sectionName });
  await page.getByRole("button", { name: "Show parents" }).click();
}

const row = (page: Page, name: string | RegExp) => page.locator("main li").filter({ hasText: name });
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
/** Server action calls (each is one batch). */
const actions = (page: Page) => {
  const sent: Request[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) sent.push(r);
  });
  return sent;
};
/** Answers every browser question with `answer.yes` and remembers them. */
function questions(page: Page) {
  const answer = { yes: false, asked: [] as string[] };
  page.on("dialog", (d) => {
    answer.asked.push(d.message());
    void (answer.yes ? d.accept() : d.dismiss());
  });
  return answer;
}
const LEAVE = "The password is not shown again. Leave this page?";
const pdfPages = async (page: Page) => (await page.pdf({ format: "A4", preferCSSPageSize: true })).toString("latin1").match(/\/Type\s*\/Page(?![s])/g)!.length;

test("view only and flag off get nothing", async ({ page }) => {
  await signIn(page, "accountant", PW);
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/admin/students");
  await expect(page.getByRole("heading", { name: "Students" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Parent logins" })).toHaveCount(0);
  await page.goto(`/admin/students/parent-logins?section_id=${section}`);
  await expect(page.getByText("Child", { exact: false })).toHaveCount(0);
  await expect(page.locator("main").getByRole("alert")).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, "admin", PW);
  await expect(page).toHaveURL(/\/home$/);
  flag(false);
  await page.goto("/admin/students");
  await expect(page.getByRole("heading", { name: "Students" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Parent logins" })).toHaveCount(0);
  await page.goto("/admin/students/parent-logins");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  flag(true);
  await page.goto("/admin/students");
  await page.getByRole("link", { name: "Parent logins" }).click();
  await expect(page).toHaveURL(/\/admin\/students\/parent-logins$/);
});

test("a section's logins are made in batches and printed", async ({ page }) => {
  await openSection(page);
  await expect(page.getByRole("list", { name: "Parents by login status" })).toContainText("No login: 13");
  for (const text of ["Never signed in: 1", "Active: 1", "Blocked: 1", "Disabled: 0"]) await expect(page.getByRole("list", { name: "Parents by login status" })).toContainText(text);
  await expect(row(page, "Staffer")).toContainText("This account has other roles");
  await expect(row(page, "Staffer").getByRole("checkbox")).toHaveCount(0);
  await expect(row(page, /Used /).getByRole("checkbox")).toHaveCount(0);
  await expect(row(page, "Unused").getByRole("checkbox")).not.toBeChecked();
  await expect(row(page, "Unused")).toContainText("The older slip stops working");
  await expect(row(page, LONG)).toContainText(`Childlong ${RUN}, Secondlong ${RUN}`);
  await noSideScroll(page);
  expect((await row(page, URDU).locator("label").boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await page.getByRole("checkbox", { checked: true }).count())).toBe(13);

  // Ticked by hand, then someone else makes a new password first: that row must say so.
  await row(page, "Unused").getByRole("checkbox").check();
  await post(`/students/guardians/${guardian.unused}/login/reset-password`);

  const sent = actions(page);
  await page.getByRole("button", { name: "Make logins (14)" }).click();
  await expect(page.getByText("New logins: 13. New passwords that replace an older slip: 1.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Yes, make them" }).dblclick();
  await expect(page.getByText("Done: 13 made, 1 skipped.")).toBeVisible({ timeout: 90_000 });
  expect(sent.length).toBe(2); // 10 + 4, nothing twice
  await expect(row(page, "Unused")).toContainText("someone else made a password just now");
  await expect(row(page, URDU)).toContainText("Login made:");
  await expect(row(page, URDU)).toContainText("Never signed in");
  await expect(page.getByText("Slips ready: 13")).toBeVisible();
  await noSideScroll(page);

  const slips = page.locator("body > .print-sheet > .slip");
  await expect(slips).toHaveCount(13);
  const first = slips.filter({ hasText: URDU });
  const [username, password] = await first.locator(".slip-code").allTextContents();
  slip = { username: username!, password: password! };
  await expect(slips.first()).toBeHidden();
  await page.emulateMedia({ media: "print" });
  for (const text of ["City Grammar", URDU, `(${sectionName})`, new URL(page.url()).host, "choose your own password", "Valid until"]) await expect(first).toContainText(text);
  await expect(page.locator("main")).toBeHidden();
  await expect(page.locator("header").first()).toBeHidden();
  // 8 to an A4 page, and no slip is cut by a page end (13 slips: 2 pages).
  expect(await pdfPages(page)).toBe(2);
  if (process.env.SHOTS) await page.pdf({ path: `${process.env.SHOTS}/slips.pdf`, format: "A4", preferCSSPageSize: true });
  await page.emulateMedia({ media: "screen" });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/list-360.png`, fullPage: true });

  const kept = await page.evaluate(() => JSON.stringify([location.href, { ...localStorage }, { ...sessionStorage }, document.cookie]));
  expect(kept).not.toContain(slip.password);

  const q = questions(page);
  await page.locator("main").getByRole("link", { name: "Students" }).click();
  expect(q.asked).toEqual([LEAVE]);
  // Browser Back asks too, and "no" keeps the page and every slip, as often as it is tried.
  for (const times of [2, 3]) {
    await page.goBack();
    await expect.poll(() => q.asked.length).toBe(times);
    await expect(slips).toHaveCount(13);
    await expect(page).toHaveURL(new RegExp(`section_id=${section}`));
  }

  await page.getByRole("button", { name: "Reload the list" }).click();
  await expect(row(page, URDU)).toContainText("Never signed in");
  await expect(page.getByRole("list", { name: "Parents by login status" })).toContainText("Never signed in: 14");
  await expect(slips).toHaveCount(13); // still printable
  expect(await page.getByRole("checkbox", { checked: true }).count()).toBe(0);

  await page.getByRole("button", { name: "Remove the slips" }).click();
  await page.getByRole("button", { name: "Yes, remove them" }).click();
  await expect(slips).toHaveCount(0);
  expect(await page.content()).not.toContain(slip.password);
  // Nothing extra is left behind: one Back is the picker again, without a question.
  await page.goBack();
  await expect(page).toHaveURL(/\/parent-logins$/);
  expect(q.asked).toHaveLength(3);
});

test("a dropped connection keeps the slips that arrived", async ({ page }) => {
  await openSection(page);
  await expect(page.getByRole("checkbox")).toHaveCount(14);
  await page.waitForLoadState("networkidle"); // ticking before the page is live would be lost
  for (const box of await page.getByRole("checkbox").all()) await box.check();
  let calls = 0;
  await page.route("**/admin/students/parent-logins**", (route) => {
    if (route.request().headers()["next-action"] && ++calls === 2) return route.abort("internetdisconnected");
    return route.continue();
  });
  await page.getByRole("button", { name: "Make logins (14)" }).click();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText("The connection dropped.", { exact: false })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText("Slips ready: 10")).toBeVisible();
  await expect(page.getByText("4 without an answer", { exact: false })).toBeVisible();
  await expect(page.locator('main [data-testid="row-result"]').filter({ hasText: "No answer" })).toHaveCount(4);
  await page.getByRole("button", { name: "Reload the list" }).click();
  await expect(page.getByTestId("row-result")).toHaveCount(0);
  await expect(page.getByText("Slips ready: 10")).toBeVisible();
  await noSideScroll(page);

  // Leaving by a link asks once; Back then shows the section without slips, and Back again the picker.
  const q = questions(page);
  q.yes = true;
  await page.locator("main").getByRole("link", { name: "Students" }).click();
  await expect(page).toHaveURL(/\/admin\/students$/);
  expect(q.asked).toEqual([LEAVE]);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`section_id=${section}`));
  await expect(page.getByTestId("slips")).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/parent-logins$/);

  // Back with slips: one question, and "yes" leaves at once.
  await page.getByLabel("Class and section").selectOption({ label: sectionName });
  await page.getByRole("button", { name: "Show parents" }).click();
  await page.waitForLoadState("networkidle");
  await row(page, "New00").getByRole("checkbox").check();
  await page.getByRole("button", { name: "Make logins (1)" }).click();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText("Slips ready: 1")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/parent-logins$/);
  await expect(page.getByTestId("slips")).toHaveCount(0);
  expect(q.asked).toEqual([LEAVE, LEAVE]);
});

test("a slip's password signs in once it is current, and says when it has expired", async ({ page }) => {
  // The batch above replaced some passwords: make a fresh one for the parent.
  const issued = await post(`/students/guardians/${guardian.urdu}/login/reset-password`);
  const username = issued.login.username as string;
  sql(`UPDATE users SET temp_password_expires_at = now() - interval '1 minute' WHERE username = '${username}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
  await signIn(page, username, issued.temporary_password);
  await expect(page.locator("main").getByRole("alert").filter({ hasText: /./ })).toHaveText("This temporary password has expired. Ask the school office for a new one.");
  await signIn(page, username, "not-the-password-1");
  await expect(page.locator("main").getByRole("alert").filter({ hasText: /./ })).toContainText("Wrong username or password.");

  const again = await post(`/students/guardians/${guardian.urdu}/login/reset-password`);
  await signIn(page, username, again.temporary_password);
  await expect(page).toHaveURL(/\/change-password/);
});
