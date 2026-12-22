import { expect, test, type Page } from "@playwright/test";

// Phase 0A slice 4: teacher marks attendance, parent home / attendance / fees (mocks/school-data.ts).
// Smoke checks only; QA owns the full suite.

async function signIn(page: Page, slug: "al-noor" | "city-grammar", role: string) {
  await page.goto(`/login?school=${slug}`);
  await page.getByRole("button", { name: role, exact: true }).click();
  await expect(page.locator("header")).toBeVisible();
}

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const main = (page: Page) => page.locator("main");

test("teacher home lists today's classes with marked / not marked @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Teacher");
  await expect(main(page).getByRole("link", { name: /Class 1 A.*Not marked/ })).toBeVisible();
  await expect(main(page).getByRole("link", { name: /Class 4 A.*Marked/ })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("mark attendance: confirm the untapped, save, undo @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Teacher");
  await main(page).getByRole("link", { name: /Class 1 A/ }).click();
  await expect(page.getByRole("heading", { name: "Mark attendance" })).toBeVisible();
  await page.getByRole("button", { name: "Absent: Ali Ahmed" }).click();
  await expect(page.getByText("Absent: 1")).toBeVisible();

  await page.getByRole("button", { name: "Save attendance (5)" }).click();
  await expect(page.getByText("4 students were not checked. They will be saved as Present.")).toBeVisible();
  await page.getByRole("button", { name: "Yes, save" }).click();
  await expect(page.getByText("Attendance saved.")).toBeVisible();
  await expect(page.getByText(/Parents are notified after 5 minutes/)).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);

  await page.getByRole("button", { name: /Undo \(\d:\d\d left\)/ }).click();
  await expect(page.getByText("Undone. Nothing was sent to parents.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save attendance (5)" })).toBeVisible();

  // Save again, then the home page shows the class as marked (same client store).
  await page.getByRole("button", { name: "Confirm the other 5 as Present" }).click();
  await page.getByRole("button", { name: "Save attendance (5)" }).click();
  await expect(page.getByText("Attendance saved.")).toBeVisible();
  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Home" }).click();
  await expect(main(page).getByRole("link", { name: /Class 1 A.*Marked/ })).toBeVisible();
});

test("correction of an already saved class sends an update @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Teacher");
  await page.goto("/teacher/attendance?section=al-noor-cls-4-a");
  await expect(page.getByText("Already saved today.")).toBeVisible();
  await expect(page.getByRole("button", { name: "No changes to save" })).toBeDisabled();
  await page.getByRole("button", { name: "Absent: Hafsa Khan" }).click();
  await page.getByRole("button", { name: "Save changes (1)" }).click();
  await expect(page.getByText("Changes saved. Parents of 1 students will get an update.")).toBeVisible();
});

test("parent: child switcher, today, dues, calendar and receipts @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Parent");
  await expect(main(page).getByRole("button", { name: /Ayesha Khan/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Not marked yet today.")).toBeVisible();
  await expect(page.getByText("Fees due")).toBeVisible();
  await expect(page.getByText("Announcements")).toHaveCount(0); // module off at Al-Noor

  await main(page).getByRole("button", { name: /Hafsa Khan/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Hafsa Khan");
  await expect(page.getByText(/Marked at/)).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);

  await page.getByRole("link", { name: "See attendance calendar" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Attendance: Hafsa Khan"); // child kept
  await expect(page.getByText(/Present this month: \d+%/)).toBeVisible();
  await page.getByRole("button", { name: "Previous month" }).click();
  await expect(page.getByText("November 2026")).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);

  await page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Fees" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Fees: Hafsa Khan");
  await expect(page.getByText(/Still due from before: November 2026/)).toBeVisible(); // Hafsa has November arrears
  await main(page).getByRole("button", { name: /Ayesha Khan/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Fees: Ayesha Khan");
  await expect(page.getByText("Receipts").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /pay/i })).toHaveCount(0);
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("City Grammar parent sees announcements and no fee card", async ({ page }) => {
  await signIn(page, "city-grammar", "Parent");
  await expect(main(page).getByText("Winter uniform", { exact: true })).toBeVisible();
  await expect(page.getByText("Fees due")).toHaveCount(0);
  await page.goto("/parent/fees");
  await expect(page.getByText("Page not found")).toBeVisible();
});

// ---- QA additions (slice 4) ----

const nav = (page: Page) => page.getByRole("navigation", { name: "Main menu" });

test("default-Present confirm: Check again saves nothing; ticking one lowers the count; counts follow taps", async ({ page }) => {
  await signIn(page, "al-noor", "Teacher");
  await page.goto("/teacher/attendance?section=al-noor-cls-1-a");
  await expect(page.getByText("Present: 5")).toBeVisible();
  await page.getByRole("button", { name: "Late: Ali Ahmed" }).click();
  await page.getByRole("button", { name: "Absent: Ayesha Khan" }).click();
  await expect(page.getByText("Present: 3")).toBeVisible();
  await expect(page.getByText("Absent: 1")).toBeVisible();
  await expect(page.getByText("Late: 1")).toBeVisible();

  await page.getByRole("button", { name: "Save attendance (5)" }).click();
  await expect(page.getByText("3 students were not checked. They will be saved as Present.")).toBeVisible();
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByText(/students were not checked/)).toHaveCount(0);
  await expect(page.getByText("Attendance saved.")).toHaveCount(0);

  // Ticking P on one untapped student counts as checked.
  const firstUnchecked = main(page).getByRole("listitem").filter({ hasText: "Not checked yet" }).first();
  await firstUnchecked.getByRole("button", { name: /^Present: / }).click();
  await page.getByRole("button", { name: "Save attendance (5)" }).click();
  await expect(page.getByText("2 students were not checked. They will be saved as Present.")).toBeVisible();
  await page.getByRole("button", { name: "Yes, save" }).click();
  await expect(page.getByText("Attendance saved.")).toBeVisible();

  // One record per student per day: reopening the same class is a correction of the same 5 marks.
  await nav(page).getByRole("link", { name: "Home" }).click();
  await expect(main(page).getByRole("link", { name: /Class 1 A.*Marked/ })).toBeVisible();
  await main(page).getByRole("link", { name: /Class 1 A/ }).click();
  await expect(page.getByRole("button", { name: "No changes to save" })).toBeDisabled();
  await expect(page.getByText("Present: 3")).toBeVisible();
  await expect(page.getByText("Absent: 1")).toBeVisible();
  await expect(page.getByText("Late: 1")).toBeVisible();
  await page.getByRole("button", { name: "Present: Ayesha Khan" }).click();
  await expect(page.getByRole("button", { name: "Save changes (1)" })).toBeEnabled();
  await page.getByRole("button", { name: "Absent: Ayesha Khan" }).click(); // back to the saved mark
  await expect(page.getByRole("button", { name: "No changes to save" })).toBeDisabled();
});

test.describe("undo on a touch phone at 360", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("save from the bottom, Undo is on screen and a real tap restores the earlier marks", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-360", "phone only");
    await signIn(page, "al-noor", "Teacher");
    // Class 4 A was already saved at 08:10: undo of a correction must put back the 08:10 marks.
    await page.goto("/teacher/attendance?section=al-noor-cls-4-a");
    const before = await page.getByText(/^(Present|Absent|Late): \d+$/).allTextContents();
    await page.getByRole("button", { name: "Absent: Hafsa Khan" }).tap();
    await page.mouse.wheel(0, 2000);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.getByRole("button", { name: "Save changes (1)" }).tap();
    const undo = page.getByRole("button", { name: /Undo \(\d:\d\d left\)/ });
    await expect(undo).toBeInViewport();
    await undo.tap();
    await expect(page.getByText("Undone. Nothing was sent to parents.")).toBeInViewport();
    expect(await page.getByText(/^(Present|Absent|Late): \d+$/).allTextContents()).toEqual(before);
    await expect(page.getByRole("button", { name: "No changes to save" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Absent: Hafsa Khan" })).toHaveAttribute("aria-pressed", "false");
  });
});

test("undo window: still there at 4:30, gone after 5 minutes and parents are notified", async ({ page }) => {
  await page.clock.install();
  await signIn(page, "al-noor", "Teacher");
  await page.goto("/teacher/attendance?section=al-noor-cls-1-a");
  await page.getByRole("button", { name: "Confirm the other 5 as Present" }).click();
  await page.getByRole("button", { name: "Save attendance (5)" }).click();
  await expect(page.getByRole("button", { name: /Undo \((5:00|4:5\d) left\)/ })).toBeVisible();
  await page.clock.fastForward("04:30");
  await expect(page.getByRole("button", { name: /Undo \(0:[0-3]\d left\)/ })).toBeVisible();
  await page.clock.fastForward("00:35");
  await expect(page.getByText("Parents have been notified.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Undo/ })).toHaveCount(0);
});

test("teacher sees only assigned sections and no fee or family data @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Teacher");
  await expect(main(page).getByRole("link", { name: /Class/ })).toHaveCount(2); // Class 1 A + Class 4 A
  // Another section in the URL (another class here, or another school's) falls back to the teacher's own class.
  for (const section of ["al-noor-cls-2-a", "city-grammar-cls-1-a", "%3Cscript%3E"]) {
    await page.goto(`/teacher/attendance?section=${section}`);
    await expect(page.getByRole("link", { name: "Class 1 A" })).toHaveAttribute("aria-current", "page");
    await expect(main(page).getByRole("group", { name: /./ }).filter({ has: page.getByRole("button", { name: /^Present: / }) })).toHaveCount(5);
  }
  // The page HTML (incl. the data sent to the browser) has no fees, guardians or other classes' students.
  const html = await page.content();
  const leaks = ["CH-26", "R-000", "Tuition fee", "Computer lab", "fee_structures", "amount_minor", "Imran Khan", "0300-4512300", "Usman Butt"];
  expect(leaks.filter((leak) => html.includes(leak))).toEqual([]);
});

test("parent page HTML has only their own children; fees page is read-only @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Parent");
  for (const path of ["/parent", "/parent/attendance", "/parent/fees"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const html = await page.content();
    expect(html).toContain("Hafsa Khan");
    // Other families of the same school: students 1003 / 1006 and the F-002 guardian.
    for (const leak of ["Fatima Malik", "Usman Butt", "Tariq Ahmed", "F-002", "fee_structures", "fee_heads", "attendance_today", "Saima Rafiq"]) {
      expect(html, `${path} contains ${leak}`).not.toContain(leak);
    }
  }
  await expect(main(page).getByRole("button", { name: /pay|edit|delete|remove|reverse/i })).toHaveCount(0);
  await expect(main(page).getByRole("link", { name: /pay|edit|delete|remove|reverse/i })).toHaveCount(0);
  await expect(main(page).locator("input, select, textarea, form")).toHaveCount(0);
  await expect(page.getByText("Pay at the school office or bank. Online payment comes later.")).toBeVisible();
});

test("announcements only where the module is on", async ({ page }) => {
  await signIn(page, "al-noor", "Parent");
  await expect(nav(page).getByRole("link", { name: "Announcements" })).toHaveCount(0);
  await page.goto("/parent/announcements");
  await expect(page.getByText("Page not found")).toBeVisible();

  await signIn(page, "city-grammar", "Parent");
  await expect(nav(page).getByRole("link", { name: "Announcements" })).toBeVisible();
  await expect(nav(page).getByRole("link", { name: "Fees" })).toHaveCount(0);
  await expect(main(page).getByText("Winter uniform", { exact: true })).toBeVisible();
});

test("teacher and parent are kept out of each other's areas, /admin and /platform", async ({ page }) => {
  for (const [role, paths] of [
    ["Teacher", ["/parent", "/parent/fees", "/parent/attendance", "/admin", "/admin/fees", "/platform"]],
    ["Parent", ["/teacher", "/teacher/attendance", "/admin", "/admin/students", "/platform"]],
  ] as const) {
    await signIn(page, "al-noor", role);
    for (const path of paths) {
      await page.goto(path);
      await expect(page, `${role} on ${path}`).toHaveURL(/\/login$/);
    }
  }
});

test("no horizontal scroll at 360 on the teacher and parent pages", async ({ page }) => {
  const pages = [
    ["Teacher", ["/teacher", "/teacher/attendance", "/teacher/attendance?section=al-noor-cls-4-a"]],
    ["Parent", ["/parent", "/parent/attendance", "/parent/fees"]],
  ] as const;
  for (const [role, paths] of pages) {
    await signIn(page, "al-noor", role);
    for (const path of paths) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await noHorizontalScroll(page), path).toBe(true);
    }
  }
});
