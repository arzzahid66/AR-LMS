import { expect, test, type Page } from "@playwright/test";

// API mode smoke checks (see playwright.api.config.ts). Two checks need the stack in a special state
// and only run when asked:
//   MODULE_OFF=fees  → fees was switched off for al-noor in the DB (psql as fss_owner, see the handoff)
//   API_DOWN=1       → the API container is stopped

const SCHOOLS = {
  "al-noor": { name: "Al-Noor Public School", color: "rgb(21, 128, 61)" },
  "city-grammar": { name: "City Grammar School", color: "rgb(29, 78, 216)" },
} as const;

async function signInAdmin(page: Page, slug: keyof typeof SCHOOLS) {
  await page.goto(`/login?school=${slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SCHOOLS[slug].name);
  await page.getByRole("button", { name: "School admin", exact: true }).click();
  await expect(page.locator("header")).toContainText(SCHOOLS[slug].name);
}
const menu = (page: Page) => page.getByRole("navigation", { name: "Main menu" }).getByRole("link");

test.describe("stack up", () => {
  test.skip(!!process.env.API_DOWN, "API is stopped");

  test("each school shows its own name, colour and menu from the API", async ({ page }) => {
    await signInAdmin(page, "al-noor");
    await expect(page.locator("header")).toHaveCSS("background-color", SCHOOLS["al-noor"].color);
    const alNoorMenu = process.env.MODULE_OFF === "fees"
      ? ["Dashboard", "Students", "Attendance", "Settings"]
      : ["Dashboard", "Students", "Attendance", "Fees", "Settings"];
    await expect(menu(page)).toHaveText(alNoorMenu);

    await signInAdmin(page, "city-grammar");
    await expect(page.locator("header")).toHaveCSS("background-color", SCHOOLS["city-grammar"].color);
    await expect(menu(page)).toHaveText(["Dashboard", "Students", "Attendance", "Announcements", "Settings"]);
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
