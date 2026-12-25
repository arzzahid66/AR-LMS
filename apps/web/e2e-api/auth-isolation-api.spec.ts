import { expect, test, type Page } from "@playwright/test";

// M1 slice 1 QA: two schools with the same usernames, protected pages when signed out, session across reload, logout.
// Read-only for the dev users' passwords (uses admin / parent, never changes them).

const SEED_PASSWORD = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";

test.skip(!!process.env.API_DOWN, "API is stopped");

const formAlert = (page: Page) => page.locator('main [role="alert"]');

async function signIn(page: Page, slug: string, username: string, password = SEED_PASSWORD) {
  await page.goto(`/login?school=${slug}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST"),
    page.getByRole("button", { name: "Sign in" }).click(),
  ]);
}

test("signed out: protected pages go to login", async ({ page }) => {
  for (const path of ["/home", "/change-password", "/admin", "/teacher", "/parent"]) {
    await page.goto(`${path}?school=al-noor`);
    await expect(page, path).toHaveURL(/\/login/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  }
});

test("the Super Admin console is not served on a school host (404)", async ({ page }) => {
  for (const path of ["/platform", "/platform/login", "/platform/schools"]) {
    const res = await page.goto(`${path}?school=al-noor`);
    expect(res?.status(), path).toBe(404);
    await expect(page.getByText("Page not found")).toBeVisible();
  }
});

test("same username in two schools: separate sessions, tokens refused across schools", async ({ page, request }) => {
  const login = async (slug: string) => {
    const res = await request.post(`${API}/api/v1/auth/login`, {
      headers: { "X-Tenant": slug },
      data: { username: "admin", password: SEED_PASSWORD },
    });
    expect(res.status(), slug).toBe(200);
    return (await res.json()) as { access_token: string; refresh_token: string };
  };
  const a = await login("al-noor");
  const b = await login("city-grammar");

  const me = (slug: string, token: string) =>
    request.get(`${API}/api/v1/auth/me`, { headers: { "X-Tenant": slug, Authorization: `Bearer ${token}` } });
  expect((await me("al-noor", a.access_token)).status()).toBe(200);
  expect((await me("city-grammar", b.access_token)).status()).toBe(200);
  expect((await me("city-grammar", a.access_token)).status()).toBe(401); // school A token on school B
  expect((await me("al-noor", b.access_token)).status()).toBe(401);

  const refreshOnOther = await request.post(`${API}/api/v1/auth/refresh`, {
    headers: { "X-Tenant": "city-grammar" },
    data: { refresh_token: a.refresh_token },
  });
  expect(refreshOnOther.status()).toBe(401); // A's refresh token is unknown to school B

  // Browser: signing in on A, then switching to B shows the login again (tokens cleared), not A's session.
  await signIn(page, "al-noor", "admin");
  await expect(page.getByText("Signed in as admin")).toBeVisible();
  await page.goto("/login?school=city-grammar");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.goto("/home");
  await expect(page).toHaveURL(/\/login/);
});

test("session survives reload, logout ends it, back button does not reopen it", async ({ page }) => {
  await signIn(page, "city-grammar", "parent");
  await expect(page).toHaveURL(/\/parent$/); // a parent-only login lands in the parent app
  await page.reload();
  await expect(page.locator("header").getByText("Signed in as Parent")).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/home");
  await expect(page).toHaveURL(/\/login/);
  await page.goBack();
  await page.reload();
  await expect(page).toHaveURL(/\/login/);
});

test("wrong password and unknown user show the same message; no overflow at 360px", async ({ page }) => {
  await signIn(page, "al-noor", "principal", "definitely-wrong-1");
  const wrong = await formAlert(page).textContent();
  await signIn(page, "al-noor", "no-such-user", "definitely-wrong-1");
  await expect(formAlert(page)).toHaveText(wrong ?? "");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});

test("double-click on sign in does not break the session", async ({ page }) => {
  await page.goto("/login?school=al-noor");
  await page.getByLabel("Username").fill("accountant");
  await page.getByLabel("Password", { exact: true }).fill(SEED_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).dblclick();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByText("Signed in as accountant")).toBeVisible();
});

test("Urdu / long username is a clean generic error", async ({ page }) => {
  await signIn(page, "al-noor", "احمد".repeat(5), "definitely-wrong-1");
  await expect(formAlert(page)).toHaveText("Wrong username or password. After several wrong tries, sign-in pauses for 15 minutes. Forgot it? Ask the school office.");
  await page.getByLabel("Username").fill("x".repeat(80));
  await page.getByLabel("Password", { exact: true }).fill("definitely-wrong-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator("main")).not.toContainText("Internal");
});
