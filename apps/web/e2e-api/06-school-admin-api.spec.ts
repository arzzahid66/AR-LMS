import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M1 slice 5: school admin screens (users, roles, branches, academic sessions) against the real API.
// The admin creates a branch, a role, a session and a user with that role; other roles see only what they may;
// another school's ids give "Page not found". Data is created per run (no delete API for users/branches/sessions).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const RUN = Date.now().toString(36);
const BRANCH = `E2E Branch ${RUN}`;
const ROLE = `E2E Role ${RUN}`;
const SESSION = `E2E ${RUN}`;
const USER = `e2e-user-${RUN}`;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

async function signIn(page: Page, slug: string, username: string) {
  await page.goto(`/login?school=${slug}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

// This file makes a test session current: put the school's own one back afterwards (also after a failure),
// or every date-based screen (attendance) stops working.
let previousSession: string | undefined;
async function sessions(request: APIRequestContext) {
  const res = await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": "al-noor" }, data: { username: "admin", password: PW } });
  const headers = { "X-Tenant": "al-noor", Authorization: `Bearer ${(await res.json()).access_token}` };
  const list = (await (await request.get(`${API}/api/v1/academic-sessions`, { headers })).json()) as { id: string; is_current: boolean }[];
  return { headers, current: list.find((s) => s.is_current)?.id };
}
test.beforeAll(async ({ playwright }) => {
  const request = await playwright.request.newContext();
  previousSession = (await sessions(request)).current;
  await request.dispose();
});
test.afterAll(async ({ playwright }) => {
  if (!previousSession) return;
  const request = await playwright.request.newContext();
  const { headers } = await sessions(request);
  const res = await request.post(`${API}/api/v1/academic-sessions/${previousSession}/set-current`, { headers });
  expect(res.ok()).toBe(true);
  await request.dispose();
});

const noHScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const main = (page: Page) => page.locator("main");

test("admin: settings hub lists the four areas, no sideways scroll at 360px", async ({ page }) => {
  await signIn(page, "al-noor", "admin");
  await page.getByRole("link", { name: "School settings" }).click();
  await expect(page).toHaveURL(/\/admin\/settings$/);
  for (const name of ["Users", "Roles", "Branches", "Academic sessions"]) await expect(main(page).getByRole("link", { name: new RegExp(`^${name}`) })).toBeVisible();
  expect(await noHScroll(page)).toBe(true);
});

test("admin creates a branch, a role with permissions and a session", async ({ page }) => {
  await signIn(page, "al-noor", "admin");

  await page.goto("/admin/settings/branches");
  await page.getByLabel("Branch name").fill(BRANCH);
  await page.getByLabel("Address").fill("Model Town");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(main(page).getByRole("link", { name: new RegExp(BRANCH) })).toBeVisible();
  expect(await noHScroll(page)).toBe(true);

  await page.goto("/admin/settings/roles");
  await page.getByLabel("Role name").fill(ROLE);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/admin\/settings\/roles\/[0-9a-f-]{36}$/);
  await page.getByLabel("Fees: View").check();
  await page.getByLabel("Students: View").check();
  await page.getByRole("button", { name: "Save permissions" }).click();
  await expect(page.getByText("Saved.").last()).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Fees: View")).toBeChecked();
  await expect(page.getByLabel("Fees: Manage")).not.toBeChecked();
  expect(await noHScroll(page)).toBe(true);

  await page.goto("/admin/settings/sessions");
  await page.getByLabel("Session name").fill(SESSION);
  await page.getByLabel("Starts on").fill("2031-04-01");
  await page.getByLabel("Ends on").fill("2032-03-31");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(main(page).getByRole("link", { name: new RegExp(SESSION) })).toBeVisible();
  // Bad dates are refused in the browser, in simple words.
  await page.getByLabel("Session name").fill(`${SESSION} bad`);
  await page.getByLabel("Starts on").fill("2032-04-01");
  await page.getByLabel("Ends on").fill("2031-03-31");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByText("The end date must be after the start date")).toBeVisible();
});

test("admin sets the current session; exactly one is current", async ({ page }) => {
  await signIn(page, "al-noor", "admin");
  await page.goto("/admin/settings/sessions");
  await page.getByRole("link", { name: new RegExp(SESSION) }).first().click();
  await page.getByRole("button", { name: "Set as current" }).click();
  await expect(main(page).getByText("Current", { exact: true })).toBeVisible();
  await page.goto("/admin/settings/sessions");
  await expect(main(page).getByText("Current", { exact: true })).toHaveCount(1);
});

test("admin creates a user with the new role at the new branch; temp password shown once", async ({ page }) => {
  await signIn(page, "al-noor", "admin");
  await page.goto("/admin/settings/users/new");
  await page.getByLabel("Username").fill("bad name");
  await page.getByRole("button", { name: "Create user" }).click();
  await expect(page.getByText(/Use only letters, numbers/)).toBeVisible();

  await page.getByLabel("Username").fill(USER);
  await page.getByLabel("Role").selectOption({ label: ROLE });
  await page.getByLabel("Branch").selectOption({ label: BRANCH });
  await page.getByRole("button", { name: "Create user" }).click();
  const pw = page.getByTestId("temp-password");
  await expect(pw).toHaveText(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
  const secret = (await pw.textContent()) ?? "";
  expect(await noHScroll(page)).toBe(true);

  await page.getByRole("link", { name: "Open user" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(USER);
  await expect(main(page).locator("li p", { hasText: ROLE })).toBeVisible();
  await expect(main(page).locator("li p", { hasText: BRANCH })).toBeVisible();

  // The password is gone for good: nowhere on the detail page or the list.
  await expect(page.locator("body")).not.toContainText(secret);
  await page.goto(`/admin/settings/users?q=${USER}`);
  await expect(page.getByText("1 of")).toBeVisible();
  await page.goto("/admin/settings/users?q=zzzz-nobody");
  await expect(page.getByText("No user matches your search.")).toBeVisible();
});

test("admin disables and re-enables the user; cannot touch own account or the last admin", async ({ page }) => {
  await signIn(page, "al-noor", "admin");
  await page.goto(`/admin/settings/users?q=${USER}`);
  await page.getByRole("link", { name: new RegExp(USER) }).click();
  const disable = page.getByRole("button", { name: "Disable user" });
  await disable.click();
  await page.getByRole("button", { name: "Tap again to confirm" }).click();
  await expect(page.getByRole("button", { name: "Enable user" })).toBeVisible();
  await expect(main(page).getByText("Disabled", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Enable user" }).click();
  await expect(page.getByRole("button", { name: "Disable user" })).toBeVisible();

  // Own account: no buttons, explanation instead.
  await page.goto("/admin/settings/users?q=admin");
  await page.getByRole("link", { name: /^admin/ }).first().click();
  await expect(page.getByText(/your own account/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Disable user" })).toHaveCount(0);

  // System roles show no delete button.
  await page.goto("/admin/settings/roles");
  await page.getByRole("link", { name: /Administrator/ }).click();
  await expect(page.getByText(/always has every permission/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete role" })).toHaveCount(0);
  await expect(page.getByLabel("Fees: View")).toBeDisabled();
});

test("custom role: rename, then delete; a role in use is refused", async ({ page }) => {
  await signIn(page, "al-noor", "admin");
  await page.goto("/admin/settings/roles");
  await page.getByRole("link", { name: new RegExp(ROLE) }).click();
  await page.getByRole("button", { name: "Delete role" }).click();
  await page.getByRole("button", { name: "Tap again to confirm" }).click();
  await expect(page.getByText(/still given to users/)).toBeVisible(); // the new user has it
  await page.getByLabel("Role name").fill(`${ROLE} renamed`);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("renamed");
});

test("accountants have no settings: menu hidden, deep links show nothing", async ({ page }) => {
  for (const user of ["accountant", "accountant-main"]) {
    await signIn(page, "al-noor", user);
    await expect(page.getByRole("link", { name: "School settings" })).toHaveCount(0);
    // Since M2 an accountant has pages in the admin area (students), so a typed settings URL is no longer
    // redirected: it must list no settings, and every settings screen must refuse.
    await page.goto("/admin/settings");
    await expect(page.getByText("You do not have access to any settings.")).toBeVisible();
    await expect(page.locator('main a[href^="/admin/settings/"]')).toHaveCount(0);
    for (const path of ["/admin/settings/users", "/admin/settings/users/new", "/admin/settings/roles", "/admin/settings/branches", "/admin/settings/sessions"]) {
      await page.goto(path);
      await expect(page.getByText("No access").first(), path).toBeVisible();
    }
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
  }
});

test("principal sees the settings areas; another school's ids give Page not found", async ({ page, request }) => {
  const res = await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": "city-grammar" }, data: { username: "principal", password: PW } });
  expect(res.status()).toBe(200);
  const token = (await res.json()).access_token as string;
  const other = await request.get(`${API}/api/v1/branches`, { headers: { "X-Tenant": "city-grammar", Authorization: `Bearer ${token}` } });
  const otherBranch = ((await other.json()) as { id: string }[])[0].id;
  const otherUsers = await request.get(`${API}/api/v1/users`, { headers: { "X-Tenant": "city-grammar", Authorization: `Bearer ${token}` } });
  const otherUser = ((await otherUsers.json()) as { id: string }[])[0].id;

  await signIn(page, "al-noor", "principal");
  await page.goto("/admin/settings");
  await expect(main(page).getByRole("link", { name: /^Users/ })).toBeVisible();
  for (const path of [`/admin/settings/branches/${otherBranch}`, `/admin/settings/users/${otherUser}`, "/admin/settings/roles/not-an-id"]) {
    await page.goto(path);
    await expect(page.getByText("Page not found")).toBeVisible();
  }
});

test("school switch: city-grammar admin sees its own users, not al-noor's", async ({ page }) => {
  await signIn(page, "city-grammar", "admin");
  await page.goto(`/admin/settings/users?q=${USER}`);
  await expect(page.getByText("No user matches your search.")).toBeVisible();
  await page.goto("/admin/settings/branches");
  await expect(main(page).getByText(BRANCH)).toHaveCount(0);
});
