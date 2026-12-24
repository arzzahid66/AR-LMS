import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M4 nightly fee check, school side. Read only: al-noor has fees on, city-grammar may have them off.
// Mismatch states are covered with mocked answers in components/fee-desk/check-render.test.ts.
const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const S = "al-noor";

test.skip(!!process.env.API_DOWN, "API is stopped");

async function check(request: APIRequestContext, username: string) {
  const login = await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": S }, data: { username, password: PW } });
  expect(login.status()).toBe(200);
  return request.get(`${API}/api/v1/fees/integrity`, { headers: { "X-Tenant": S, Authorization: `Bearer ${(await login.json()).access_token}` } });
}
async function signIn(page: Page, username: string) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("a whole-school viewer sees the last check on the fees home and the findings page", async ({ page, request }) => {
  const res = await check(request, "admin");
  expect(res.status()).toBe(200);
  const { latest, last_completed: done, stale } = await res.json();
  const clean = latest?.status === "ok" && done?.status === "ok" && !stale;

  await signIn(page, "admin");
  await page.goto("/admin/fees");
  const line = page.getByTestId("fee-check-line");
  await expect(line).toContainText("Last");
  await expect(line.getByText("all fee records add up")).toHaveCount(clean ? 1 : 0);
  await expect(page.getByTestId("fee-check-banner")).toHaveCount(stale || done?.status === "mismatch" || latest?.status === "failed" ? 1 : 0);
  expect(await noSideScroll(page)).toBe(true);

  await line.getByRole("link", { name: "Details" }).click();
  await expect(page).toHaveURL(/\/admin\/fees\/check$/);
  await expect(page.getByRole("heading", { name: "Fee check" })).toBeVisible();
  if (clean) await expect(page.getByText("No problems found.")).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
});

test("a branch cashier gets 403 from the API and sees nothing, and no error", async ({ page, request }) => {
  expect((await check(request, "accountant-main")).status()).toBe(403);
  await signIn(page, "accountant-main");
  await expect(page.getByTestId("fee-check-banner")).toHaveCount(0);
  await page.goto("/admin/fees");
  await expect(page.getByRole("link", { name: "Collect fee" })).toBeVisible();
  await expect(page.getByTestId("fee-check-line")).toHaveCount(0);
  await expect(page.getByTestId("fee-check-banner")).toHaveCount(0);
  await page.goto("/admin/fees/check");
  await expect(page).toHaveURL(/\/admin\/fees$/);
});
