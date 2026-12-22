import { expect, test, type Page } from "@playwright/test";

// Phase 0A slice 3: school admin dashboard, students, registration, fees (mock data in mocks/school-data.ts).
// Smoke checks only; QA owns the full suite. Changes live in client state, so each flow uses client navigation.

async function signIn(page: Page, slug: "al-noor" | "city-grammar", role: string) {
  await page.goto(`/login?school=${slug}`);
  await page.getByRole("button", { name: role, exact: true }).click();
  await expect(page.locator("header")).toBeVisible();
}

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

const main = (page: Page) => page.locator("main");

test("dashboard follows modules: City Grammar has no fee cards @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "School admin");
  await expect(main(page).getByText("Fees billed this month")).toBeVisible();
  await expect(main(page).getByText("Overdue fees")).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);

  await signIn(page, "city-grammar", "School admin");
  await expect(main(page).getByText("Attendance today")).toBeVisible();
  await expect(main(page).getByText("Fees billed this month")).toHaveCount(0);
});

test("students search by guardian phone and the empty state @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "School admin");
  await page.goto("/admin/students");
  await expect(page.getByText("29 of 30 students")).toBeVisible();
  const search = page.getByLabel("Search");
  await search.fill("Ayesha Khan");
  await expect(page.getByText("1 of 30 students")).toBeVisible();
  await search.fill("03004512300"); // guardian phone typed without the dash: Ayesha and her sister Hafsa
  await expect(page.getByText("2 of 30 students")).toBeVisible();
  await search.fill("zzzz");
  await expect(page.getByText("No student matches these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByText("30 of 30 students")).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("registration: errors, duplicate admission no. in this school, then save @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "School admin");
  await page.goto("/admin/students");
  await page.getByRole("link", { name: "Register student" }).first().click();

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Please fill this in.").first()).toBeVisible();
  await page.getByLabel("First name").fill("Sara");
  await page.getByLabel("Last name").fill("Malik");
  await page.getByLabel("Date of birth").fill("2016-05-04");
  await page.getByLabel("Female").check();
  await page.getByLabel("Form-B no. (optional)").fill("3520212345671"); // iOS number pad: no dashes
  await page.getByRole("button", { name: "Next" }).click();

  await page.getByLabel("New family").check();
  await page.getByLabel("Guardian first name").fill("Kashif");
  await page.getByLabel("Last name").fill("Malik");
  await page.getByLabel("Mobile number").fill("0300-12");
  await page.getByLabel("Father").check();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Please enter a mobile number like 0300-1234567.")).toBeVisible();
  await page.getByLabel("Mobile number").fill("0300-7654321");
  await page.getByRole("button", { name: "Next" }).click();

  await page.getByLabel("Class and section").selectOption({ label: "Class 3 A" });
  await page.getByLabel("Admission no.").fill("1001");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("This admission no. is already used in this school.")).toBeVisible();
  await page.getByLabel("Admission no.").fill("2001");
  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByText("35202-1234567-1")).toBeVisible(); // saved and shown with dashes
  await page.getByRole("button", { name: "Save student" }).click();
  await expect(page.getByText("Student registered")).toBeVisible();
  await page.getByRole("link", { name: "Open profile" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sara Malik");
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("counter collection: partial payment, then reverse it @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Accountant");
  await page.goto("/admin/fees");
  await page.getByRole("link", { name: "Collect fee" }).first().click();
  await page.getByLabel("Find challan").fill("1003"); // Fatima Malik: Rs 2,500 due, no arrears
  await page.locator("main").getByRole("button", { name: /Fatima Malik/ }).click();

  await page.getByLabel("Amount received (Rs)").fill("abc");
  await page.getByRole("button", { name: "Preview receipt" }).click();
  await expect(page.getByText("Please enter an amount like 2500 or 2500.50.")).toBeVisible();
  await page.getByLabel("Amount received (Rs)").fill("1000");
  await page.getByRole("button", { name: "Preview receipt" }).click();
  await expect(page.getByText("Receiving Rs 1,000 by Cash")).toBeVisible();
  await page.getByRole("button", { name: "Confirm payment" }).click();
  await expect(page.getByText(/Payment saved: receipt R-/)).toBeVisible();

  await expect(page.getByText("This challan's balance: Rs 1,500")).toBeVisible();

  await page.getByRole("link", { name: "Open challan" }).click();
  await expect(page.getByText("To pay now")).toHaveCount(0); // no arrears on this challan
  await page.getByRole("button", { name: "Reverse payment" }).last().click();
  await page.getByRole("button", { name: "Reverse payment" }).last().click(); // submit without reason
  await expect(page.getByText("Please write a reason (at least 5 letters).")).toBeVisible();
  await page.getByLabel("Reason").fill("Wrong amount typed");
  await page.getByRole("button", { name: "Reverse payment" }).last().click();
  await expect(page.getByText(/Reversal of R-.*Wrong amount typed/)).toBeVisible();
  await expect(page.getByText(/Reversed by R-/)).toBeVisible();
  await expect(page.getByText("Unpaid").first()).toBeVisible(); // balance back to Rs 2,500, computed from allocations
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("generate challans for the class without December challans @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "School admin");
  await page.goto("/admin/fees");
  await page.getByRole("link", { name: "Generate challans" }).first().click();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByText("Please choose a class.")).toBeVisible();
  await page.getByLabel("Class").selectOption({ label: "Class 5" });
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByText(/plus previous balance/).first()).toBeVisible();
  await page.getByRole("button", { name: /Issue \d+ challans/ }).click();
  await expect(page.getByText(/\d+ challans issued/)).toBeVisible();
});

test("teacher cannot open admin student or fee pages", async ({ page }) => {
  await signIn(page, "al-noor", "Teacher");
  for (const path of ["/admin/students", "/admin/students/new", "/admin/fees/collect"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }
});

test("receipt links every challan the payment went to (arrears first) @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Accountant");
  await page.goto("/admin/fees");
  await page.getByRole("link", { name: "Collect fee" }).first().click();
  await page.getByLabel("Find challan").fill("1006"); // Usman Butt: Rs 1,500 November arrears + Rs 2,500 December
  await page.locator("main").getByRole("button", { name: /Usman Butt/ }).click();
  await page.getByLabel("Amount received (Rs)").fill("2000");
  await page.getByRole("button", { name: "Preview receipt" }).click();
  await page.getByRole("button", { name: "Confirm payment" }).click();
  await expect(page.getByText(/Payment saved: receipt R-/)).toBeVisible();
  const older = page.getByRole("link", { name: /CH-2611-0006/ });
  await expect(older).toContainText("Rs 1,500");
  await expect(page.getByRole("link", { name: /CH-2612-0006/ })).toContainText("Rs 500");
  await older.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("CH-2611-0006");
  await expect(page.getByRole("button", { name: "Reverse payment" }).last()).toBeVisible();
});

// ---- QA additions (slice 3) ----

async function collect(page: Page, query: string, name: RegExp, amount: string | "full") {
  await page.getByLabel("Find challan").fill(query);
  await page.locator("main").getByRole("button", { name }).click();
  if (amount === "full") await page.getByRole("button", { name: "Full", exact: true }).click();
  else await page.getByLabel("Amount received (Rs)").fill(amount);
  await page.getByRole("button", { name: "Preview receipt" }).click();
  await page.getByRole("button", { name: "Confirm payment" }).click();
  await expect(page.getByText(/Payment saved: receipt R-/)).toBeVisible();
}

test("same name and admission no. in both schools: each school sees only its own @desktop", async ({ page }) => {
  // Admission no. 1001 = "Ayesha Khan" in both schools; Al-Noor: Class 1 A, guardian Imran Khan; City Grammar: Nursery A, Waqas Khan.
  const own = { "al-noor": ["Class 1 A", "Imran Khan"], "city-grammar": ["Nursery A", "Waqas Khan"] } as const;
  for (const [slug, other] of [["al-noor", "city-grammar"], ["city-grammar", "al-noor"]] as const) {
    await signIn(page, slug, "School admin");
    await page.goto("/admin/students");
    for (const q of ["Ayesha Khan", "1001"]) {
      await page.getByLabel("Search").fill(q);
      await expect(page.getByText("1 of 30 students")).toBeVisible();
      for (const text of own[slug]) await expect(main(page)).toContainText(text);
      for (const text of own[other]) await expect(main(page)).not.toContainText(text);
    }
    // The other school's student id is not reachable by URL.
    await page.goto(`/admin/students/${other}-stu-01`);
    await expect(page.getByText("Page not found")).toBeVisible();
  }
});

test("admission no. is unique within the school, also for a student just added", async ({ page }) => {
  await signIn(page, "city-grammar", "School admin");
  await page.goto("/admin/students");
  await page.getByRole("link", { name: "Register student" }).first().click();
  // Step 1: possible duplicate (same name + DOB in this school) is a warning, not a block. CG 1001 Ayesha Khan, DOB 2020-01-01.
  await page.getByLabel("First name").fill("Ayesha");
  await page.getByLabel("Last name").fill("Khan");
  await page.getByLabel("Date of birth").fill("2026-01-01"); // under 2 years old
  await page.getByLabel("Female").check();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("the student should be 2 to 25 years old")).toBeVisible();
  await page.getByLabel("Date of birth").fill("2020-01-01");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText(/Check: Ayesha Khan with the same date of birth is already in this school \(1001, Nursery A\)/)).toBeVisible();

  // Step 2: existing family of this school only.
  await page.getByLabel("Already in this school").check();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Please choose a family.")).toBeVisible();
  const family = page.getByLabel("Choose the family");
  await expect(family.locator("option", { hasText: "Waqas Khan" })).not.toHaveCount(0);
  await expect(family.locator("option", { hasText: "Imran Khan" })).toHaveCount(0); // Al-Noor's guardian
  await family.selectOption({ index: 1 });
  await page.getByRole("button", { name: "Next" }).click();

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Please choose a class and section.")).toBeVisible();
  await page.getByLabel("Class and section").selectOption({ label: "Prep A" });
  await page.getByLabel("Admission no.").fill("1030"); // this school's inactive student still holds it
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("This admission no. is already used in this school.")).toBeVisible();
  await page.getByLabel("Admission no.").fill("bad no!");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Use letters, numbers and dashes only (up to 20).")).toBeVisible();
  await page.getByLabel("Admission no.").fill("3001");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Save student" }).click();
  await expect(page.getByText("Student registered")).toBeVisible();

  // The new number is now taken in this school.
  await page.getByRole("button", { name: "Register another" }).click();
  await page.getByLabel("First name").fill("Dua");
  await page.getByLabel("Last name").fill("Shah");
  await page.getByLabel("Date of birth").fill("2018-03-03");
  await page.getByLabel("Female").check();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByLabel("Already in this school").check();
  await page.getByLabel("Choose the family").selectOption({ index: 2 });
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByLabel("Class and section").selectOption({ label: "Prep A" });
  await page.getByLabel("Admission no.").fill("3001");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("This admission no. is already used in this school.")).toBeVisible();
});

test("payments: part, part, then full; over-payment refused; totals to the paisa @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Accountant");
  await page.goto("/admin/fees/collect");
  // Fatima Malik (1003): Rs 2,500 due, no arrears.
  await page.getByLabel("Find challan").fill("1003");
  await page.locator("main").getByRole("button", { name: /Fatima Malik/ }).click();
  await page.getByLabel("Amount received (Rs)").fill("2500.01");
  await page.getByRole("button", { name: "Preview receipt" }).click();
  await expect(page.getByText("The amount is more than what is due (Rs 2,500).")).toBeVisible();
  await page.getByLabel("Amount received (Rs)").fill("0");
  await page.getByRole("button", { name: "Preview receipt" }).click();
  await expect(page.getByText("The amount must be more than zero.")).toBeVisible();
  await page.getByLabel("Amount received (Rs)").fill("1000.50");
  await page.getByRole("button", { name: "Preview receipt" }).click();
  await expect(page.getByText("Left to pay after this: Rs 1,499.50")).toBeVisible();
  await page.getByRole("button", { name: "Confirm payment" }).click();
  await expect(page.getByText("This challan's balance: Rs 1,499.50")).toBeVisible();

  await page.getByRole("button", { name: "Collect another" }).click();
  await collect(page, "1003", /Fatima Malik/, "499.50");
  await expect(page.getByText("This challan's balance: Rs 1,000")).toBeVisible();

  await page.getByRole("button", { name: "Collect another" }).click();
  await page.getByLabel("Find challan").fill("1003");
  await expect(page.locator("main").getByRole("button", { name: /Fatima Malik/ })).toContainText("Rs 1,000");
  await collect(page, "1003", /Fatima Malik/, "full");
  await expect(page.getByText("This challan's balance: Rs 0")).toBeVisible();

  // Fully paid: nothing left to collect; the challan shows Paid and three receipts.
  await page.getByRole("button", { name: "Collect another" }).click();
  await page.getByLabel("Find challan").fill("1003");
  await expect(page.getByText("Nothing to collect for this. Check the number.")).toBeVisible();
  await collect(page, "1006", /Usman Butt/, "full"); // arrears + this month, oldest first
  await expect(page.getByRole("link", { name: /CH-2611-0006/ })).toContainText("Rs 1,500");
  await expect(page.getByRole("link", { name: /CH-2612-0006/ })).toContainText("Rs 2,500");
  await expect(page.getByText("This challan's balance: Rs 0")).toBeVisible();
});

test("part payment with arrears goes to the oldest challan only", async ({ page }) => {
  await signIn(page, "al-noor", "Accountant");
  await page.goto("/admin/fees/collect");
  await page.getByLabel("Find challan").fill("1006");
  await page.locator("main").getByRole("button", { name: /Usman Butt/ }).click();
  await expect(page.getByText("To pay now: Rs 4,000")).toBeVisible();
  await page.getByLabel("Amount received (Rs)").fill("1000");
  await page.getByRole("button", { name: "Preview receipt" }).click();
  // Allocation lines sit between "Goes to" and "Left to pay": only November, Rs 1,000.
  await expect(main(page)).toContainText(/Goes to \(oldest first\):CH-2611-0006 · November 2026Rs 1,000Left to pay/);
  await expect(page.getByText("Left to pay after this: Rs 3,000")).toBeVisible();
});

test("reversal: needs a reason, only once, balance goes back up; no edit/delete/mark paid @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Accountant");
  await page.goto("/admin/fees/collect");
  await collect(page, "1003", /Fatima Malik/, "1000");
  await page.getByRole("button", { name: "Collect another" }).click();
  await collect(page, "1003", /Fatima Malik/, "500");
  await page.getByRole("link", { name: "Open challan" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("CH-2612-0003");
  const balance = main(page).getByRole("listitem").filter({ hasText: /^BalanceRs/ });
  await expect(balance).toHaveText("BalanceRs 1,000"); // 2,500 - 1,000 - 500

  const reverseButtons = main(page).getByRole("button", { name: "Reverse payment" });
  await expect(reverseButtons).toHaveCount(2);
  const row = main(page).getByRole("listitem").filter({ has: page.getByRole("button", { name: "Reverse payment" }) }).first();
  await row.getByRole("button", { name: "Reverse payment" }).click();
  await row.getByLabel("Reason").fill("abc");
  await row.getByRole("button", { name: "Reverse payment" }).click();
  await expect(row.getByText("Please write a reason (at least 5 letters).")).toBeVisible();
  await row.getByLabel("Reason").fill("Cheque bounced");
  await row.getByRole("button", { name: "Reverse payment" }).click();
  await expect(page.getByText(/Reversal of R-.*Cheque bounced/)).toBeVisible();
  await expect(main(page)).toContainText("-Rs 1,000");
  // Neither the reversed payment nor the reversal can be reversed again: one button left (the Rs 500 payment).
  await expect(reverseButtons).toHaveCount(1);
  await expect(balance).toHaveText("BalanceRs 2,000"); // back up by the reversed Rs 1,000
  await expect(main(page).getByRole("listitem").filter({ hasText: /^Paid \(from payments\)/ })).toHaveText("Paid (from payments)Rs 500");

  // Record is insert/reverse only: no edit, delete or "mark as paid" anywhere on fee pages.
  const forbidden = /edit|delete|remove|mark as paid|mark paid/i;
  for (const path of [new URL(page.url()).pathname, "/admin/fees", "/admin/fees/collect"]) {
    await page.goto(path);
    await expect(page.locator("main h1")).toBeVisible();
    await expect(main(page).getByRole("button", { name: forbidden })).toHaveCount(0);
    await expect(main(page).getByRole("link", { name: forbidden })).toHaveCount(0);
  }
});

test("accountant dashboard: fee parts only @desktop", async ({ page }) => {
  await signIn(page, "al-noor", "Accountant");
  await expect(main(page).getByText("Fees billed this month")).toBeVisible();
  await expect(main(page).getByText("Outstanding (all months)")).toBeVisible();
  await expect(main(page).getByText("Overdue fees")).toBeVisible();
  await expect(main(page).getByText("Attendance today")).toHaveCount(0);
  await expect(main(page).getByText("Students", { exact: true })).toHaveCount(0);
  await expect(main(page).getByRole("link", { name: "Collect fee" })).toBeVisible();
});

test("City Grammar (fees off): no fee UI anywhere, fee URLs are not found", async ({ page }) => {
  await signIn(page, "city-grammar", "School admin");
  await expect(main(page).getByRole("link", { name: /Collect fee|Generate challans/ })).toHaveCount(0);
  await page.goto("/admin/students/city-grammar-stu-01");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Ayesha Khan");
  await expect(main(page)).not.toContainText("Still to pay");
  for (const path of ["/admin/fees", "/admin/fees/collect", "/admin/fees/generate", "/admin/fees/challans/city-grammar-fee-1"]) {
    await page.goto(path);
    await expect(page.getByText("Page not found"), path).toBeVisible();
  }
  await signIn(page, "city-grammar", "Accountant");
  await page.goto("/admin/fees");
  await expect(page.getByText("Page not found")).toBeVisible();
});

test("parent is kept out of /admin", async ({ page }) => {
  await signIn(page, "al-noor", "Parent");
  for (const path of ["/admin", "/admin/students", "/admin/students/new", "/admin/fees", "/admin/fees/generate"]) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/login$/);
  }
});

test("no horizontal scroll at 360 on the admin pages", async ({ page }) => {
  await signIn(page, "al-noor", "School admin");
  for (const path of [
    "/admin",
    "/admin/students",
    "/admin/students/al-noor-stu-01",
    "/admin/students/new",
    "/admin/fees",
    "/admin/fees/collect",
    "/admin/fees/generate",
    "/admin/fees/challans/al-noor-fee-1",
  ]) {
    await page.goto(path);
    await expect(page.locator("main h1")).toBeVisible();
    expect(await noHorizontalScroll(page), path).toBe(true);
  }
});
