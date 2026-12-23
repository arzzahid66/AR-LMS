import { expect, test, type Page } from "@playwright/test";

// API mode smoke checks (see playwright.api.config.ts). One check needs the API stopped and only runs
// when asked: API_DOWN=1. The module menu per school is checked in mock mode (e2e/shell.spec.ts) until
// role areas open in API mode (M1 slice 2); here the signed-in home shows the school's own branding.

const SCHOOLS = {
  "al-noor": { name: "Al-Noor Public School", color: "rgb(21, 128, 61)" },
  "city-grammar": { name: "City Grammar School", color: "rgb(29, 78, 216)" },
} as const;

async function signIn(page: Page, slug: keyof typeof SCHOOLS) {
  await page.goto(`/login?school=${slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SCHOOLS[slug].name);
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("fss-dev-pass-2026");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.locator("header")).toContainText(SCHOOLS[slug].name);
}

test.describe("stack up", () => {
  test.skip(!!process.env.API_DOWN, "API is stopped");

  test("each school shows its own name and colour from the API", async ({ page }) => {
    await signIn(page, "al-noor");
    await expect(page.locator("header")).toHaveCSS("background-color", SCHOOLS["al-noor"].color);

    await signIn(page, "city-grammar"); // switching school signs out (per-school logins)
    await expect(page.locator("header")).toHaveCSS("background-color", SCHOOLS["city-grammar"].color);
    await expect(page.locator("header")).not.toContainText("Al-Noor");
  });

  test("manifest comes from the API; unknown school is 404 and never another school", async ({ request, page }) => {
    const res = await request.get("/manifest/city-grammar");
    expect(res.status()).toBe(200);
    expect((await res.json()).name).toBe("City Grammar School");
    expect((await request.get("/manifest/no-such-school")).status()).toBe(404);

    await page.goto("/login?school=no-such-school");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("School not found");
    await expect(page.locator("body")).not.toContainText("Al-Noor");
  });
});

test("API down shows the error page", async ({ page }) => {
  test.skip(!process.env.API_DOWN, "set API_DOWN=1 with the API stopped");
  await page.goto("/login?school=al-noor");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("We can't reach the school's server");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("City Grammar");
});
