import { expect, test, type Page } from "@playwright/test";

// Phase 0A slice 2: Super Admin console on mock data (mocks/platform.ts). Smoke checks only; QA owns the suite.

async function signInSuperAdmin(page: Page) {
  await page.goto("/login?school=al-noor");
  await page.getByRole("button", { name: "Super admin", exact: true }).click();
  await expect(page.locator("header")).toContainText("Platform console");
}

function hasHorizontalScroll(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
}

test("home summary links to schools and flags @desktop", async ({ page }) => {
  await signInSuperAdmin(page);
  await expect(page.getByText("6 schools")).toBeVisible();
  await expect(page.getByText("2 in pilot")).toBeVisible();
  await page.getByRole("link", { name: /Schools/ }).filter({ hasText: "6 schools" }).click();
  await expect(page).toHaveURL(/\/platform\/schools$/);
  expect(await hasHorizontalScroll(page)).toBe(false);
});

test("schools search filters and shows an empty state @desktop", async ({ page }) => {
  await signInSuperAdmin(page);
  await page.goto("/platform/schools");
  await expect(page.getByText("6 of 6 schools")).toBeVisible();
  const search = page.getByLabel("Search schools");
  await search.fill("grammar");
  await expect(page.getByText("1 of 6 schools")).toBeVisible();
  await expect(page.getByRole("link", { name: /City Grammar School/ }).filter({ visible: true })).toHaveCount(1);
  await search.fill("zzz");
  await expect(page.getByText("No school matches")).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.getByText("6 of 6 schools")).toBeVisible();
});

test("school detail: module switch and suspend are local only @desktop", async ({ page }) => {
  await signInSuperAdmin(page);
  await page.goto("/platform/schools/city-grammar");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("City Grammar School");
  await expect(page.getByText("Prototype: changes are not saved")).toBeVisible();

  const fees = page.getByRole("switch", { name: "Fees" });
  await expect(fees).toHaveAttribute("aria-checked", "false");
  await fees.click();
  await expect(fees).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Suspend school" }).click();
  await expect(page.getByText("Suspended: staff and parents cannot sign in")).toBeVisible();
  await page.getByRole("button", { name: "Reactivate school" }).click();
  await expect(page.getByText("Suspended: staff and parents cannot sign in")).toHaveCount(0);
  expect(await hasHorizontalScroll(page)).toBe(false);

  await page.goto("/platform/schools/no-such-school");
  await expect(page.getByText("Page not found")).toBeVisible();
});

test("feature flag: move to pilot and pick a school @desktop", async ({ page }) => {
  await signInSuperAdmin(page);
  await page.goto("/platform/feature-flags");
  const card = page.getByRole("listitem").filter({ hasText: "fees.online_payment" });
  await expect(card).toContainText("Off for all schools.");
  await card.getByLabel("Stage").selectOption("pilot");
  await expect(card).toContainText("Pick at least one pilot school");
  await card.getByRole("button", { name: "Al-Noor Public School" }).click();
  await expect(card).toContainText("On for pilot schools only (1).");
  await card.getByLabel("Stage").selectOption("general");
  await expect(card).toContainText("On for all schools.");
  expect(await hasHorizontalScroll(page)).toBe(false);
});

// QA additions (slice 2).
const CONSOLE_PAGES = ["/platform", "/platform/schools", "/platform/schools/green-valley", "/platform/feature-flags"];

test("school roles are kept out of the console @desktop", async ({ page }) => {
  for (const role of ["School admin", "Accountant", "Teacher", "Parent"]) {
    await page.goto("/login?school=al-noor");
    await page.getByRole("button", { name: role, exact: true }).click();
    await expect(page.locator("header")).toContainText("Al-Noor Public School");
    for (const path of [...CONSOLE_PAGES, "/platform/schools/al-noor"]) {
      await page.goto(path);
      await expect(page, `${role} on ${path}`).toHaveURL(/\/login$/);
    }
  }
});

test("schools search by subdomain; cards at 360, table at desktop @desktop", async ({ page }, testInfo) => {
  await signInSuperAdmin(page);
  await page.goto("/platform/schools");
  const table = page.getByRole("table");
  if (testInfo.project.name === "desktop") {
    await expect(table).toBeVisible();
    await expect(table.getByRole("row")).toHaveCount(7); // header + 6 schools
  } else {
    await expect(table).toBeHidden();
    await expect(page.getByRole("main").getByRole("listitem").filter({ visible: true })).toHaveCount(6);
  }
  await page.getByLabel("Search schools").fill("bright-future");
  await expect(page.getByText("1 of 6 schools")).toBeVisible();
  await expect(page.getByRole("link", { name: /Bright Future Academy/ }).filter({ visible: true })).toHaveCount(1);
  await page.getByRole("link", { name: /Bright Future Academy/ }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/platform\/schools\/bright-future$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Bright Future Academy");
});

test("suspended school shows the note until Reactivate", async ({ page }) => {
  await signInSuperAdmin(page);
  await page.goto("/platform/schools/green-valley");
  const note = page.getByText("Suspended: staff and parents cannot sign in");
  await expect(note).toBeVisible();
  await page.getByRole("button", { name: "Reactivate school" }).click();
  await expect(note).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Suspend school" })).toBeVisible();
});

test("pilot warning goes away once a school is picked", async ({ page }) => {
  await signInSuperAdmin(page);
  await page.goto("/platform/feature-flags");
  const card = page.getByRole("listitem").filter({ hasText: "fees.online_payment" });
  await card.getByLabel("Stage").selectOption("pilot");
  const warning = card.getByText("Pick at least one pilot school");
  await expect(warning).toBeVisible();
  const chip = card.getByRole("button", { name: /City Grammar School/ });
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(warning).toHaveCount(0);
  await chip.click();
  await expect(warning).toBeVisible();
});

test("console pages have no school manifest and a neutral theme", async ({ page }) => {
  await signInSuperAdmin(page);
  for (const path of CONSOLE_PAGES) {
    await page.goto(path);
    await expect(page.locator('link[rel="manifest"]'), path).toHaveCount(0);
    await expect(page.locator('meta[name="theme-color"]'), path).toHaveAttribute("content", "#171717");
  }
});

test("no horizontal scroll at 360 on console pages", async ({ page }) => {
  await signInSuperAdmin(page);
  for (const path of CONSOLE_PAGES) {
    await page.goto(path);
    await expect(page.locator("header")).toBeVisible();
    expect(await hasHorizontalScroll(page), path).toBe(false);
  }
});
