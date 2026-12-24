import { expect, test, type Page } from "@playwright/test";

// M1 slice 5 owner story, second half: the user the admin creates signs in with the temp password, must change it,
// sees only what the role allows; disabled -> login refused; enabled -> login works again.

const PW = "fss-dev-pass-2026";
const NEW_PW = "Garden-path-2027-qa";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const RUN = Date.now().toString(36);
const ROLE = `QA Clerk ${RUN}`;
const USER = `qa-clerk-${RUN}`;
let temp = "";

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

async function signIn(page: Page, username: string, password: string) {
  await page.goto("/login?school=al-noor");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}
const apiLogin = async (request: import("@playwright/test").APIRequestContext, password: string) =>
  (await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": "al-noor" }, data: { username: USER, password } })).status();

test("admin creates a role (fees view only) and a user with it", async ({ page }) => {
  await signIn(page, "admin", PW);
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/admin/settings/roles");
  await page.getByLabel("Role name").fill(ROLE);
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByLabel("Fees: View").check();
  await page.getByRole("button", { name: "Save permissions" }).click();
  await expect(page.getByText("Saved.").last()).toBeVisible();
  await page.goto("/admin/settings/users/new");
  await page.getByLabel("Username").fill(USER);
  await page.getByLabel("Role").selectOption({ label: ROLE });
  await page.getByRole("button", { name: "Create user" }).click();
  temp = ((await page.getByTestId("temp-password").textContent()) ?? "").trim();
  expect(temp).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
});

test("new user must change the temp password, then sees no settings", async ({ page, request }) => {
  await signIn(page, USER, temp);
  await expect(page).toHaveURL(/\/change-password$/);
  await page.goto("/home");
  await expect(page).toHaveURL(/\/change-password$/); // blocked until changed
  await page.getByLabel("Current password").fill(temp);
  await page.getByLabel("New password", { exact: true }).fill(NEW_PW);
  await page.getByLabel("Repeat new password").fill(NEW_PW);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page).not.toHaveURL(/change-password|login/, { timeout: 15_000 });
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "School settings" })).toHaveCount(0);
  // With fees.view this user has a menu (Fees), so the settings pages open but offer and show nothing.
  await page.goto("/admin/settings");
  await expect(page.locator("main")).toContainText("You do not have access to any settings.");
  await expect(page.locator("main").getByRole("link")).toHaveCount(0);
  for (const path of ["/admin/settings/users", "/admin/settings/roles", "/admin/settings/branches", "/admin/settings/sessions"]) {
    await page.goto(path);
    await expect(page.locator("main").getByText("No access", { exact: true })).toBeVisible();
    await expect(page.locator("main").getByRole("link")).toHaveCount(0);
  }
  expect(await apiLogin(request, temp)).toBe(401);
  expect(await apiLogin(request, NEW_PW)).toBe(200);
});

test("admin disables the user: login refused; enables: login works", async ({ page, request }) => {
  await signIn(page, "admin", PW);
  await expect(page).toHaveURL(/\/home$/);
  await page.goto(`/admin/settings/users?q=${USER}`);
  await page.getByRole("link", { name: new RegExp(USER) }).click();
  await page.getByRole("button", { name: "Disable user" }).click();
  await page.getByRole("button", { name: "Tap again to confirm" }).click();
  await expect(page.getByRole("button", { name: "Enable user" })).toBeVisible();
  expect(await apiLogin(request, NEW_PW)).not.toBe(200);
  const p2 = await page.context().browser()!.newPage();
  await p2.goto(`http://localhost:${process.env.PORT ?? 3200}/login?school=al-noor`);
  await p2.getByLabel("Username").fill(USER);
  await p2.getByLabel("Password", { exact: true }).fill(NEW_PW);
  await p2.getByRole("button", { name: "Sign in" }).click();
  await expect(p2).toHaveURL(/\/login/);
  await p2.close();
  await page.getByRole("button", { name: "Enable user" }).click();
  await expect(page.getByRole("button", { name: "Disable user" })).toBeVisible();
  expect(await apiLogin(request, NEW_PW)).toBe(200);
});
