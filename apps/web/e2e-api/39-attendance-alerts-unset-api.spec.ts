import { expect, test } from "@playwright/test";

// Run only against an API started without VAPID keys (NO_VAPID=1): sending is not set up.
test.skip(!process.env.NO_VAPID, "needs an API without VAPID keys");

test("parents and the office are told sending is not set up", async ({ page }) => {
  await page.goto("/login?school=al-noor");
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("fss-dev-pass-2026");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(home|admin)/);
  await page.goto("/admin/attendance");
  await expect(page.getByTestId("alerts-panel")).toContainText("sending is not set up on the server");

  await page.context().clearCookies({ name: /^fss_(at|rt)$/ });
  await page.goto("/login?school=al-noor");
  await page.getByLabel("Username").fill(process.env.NO_VAPID_PARENT!);
  await page.getByLabel("Password", { exact: true }).fill("Parent-own-pass-77!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/parent$/);
  await expect(page.getByTestId("today-card")).toBeVisible();
  await expect(page.getByTestId("alerts-card")).toHaveCount(0); // Home never nags about it
  await page.goto("/parent/more");
  await expect(page.getByTestId("alerts-card")).toContainText("Alerts are not ready yet.");
  await expect(page.getByRole("button", { name: "Turn on alerts" })).toHaveCount(0);
});
