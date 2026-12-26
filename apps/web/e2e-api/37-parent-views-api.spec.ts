import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M5: a parent sees their own children's attendance and fees. Uses the seeded students and fees of al-noor
// (adds a guardian login to one of them) and city-grammar (module `fees` off): run on a throwaway database.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const RUN = Date.now().toString(36);
const OWN = "Parent-own-pass-77!";
const SHOTS = process.env.SHOTS_DIR;

test.skip(!process.env.QA_PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 120_000 });

type Parent = { username: string };
let api: APIRequestContext;
const tokens: Record<string, string> = {};
const parents: Record<string, Parent> = {};
let paying = { id: "", name: "", receipt: "", due: 0 };
let fresh = { id: "", name: "" };
let otherChild = "";

async function call(school: string, method: string, path: string, data?: unknown, token = tokens[school]) {
  const res = await api.fetch(`${API}/api/v1${path}`, { method, data, headers: { "X-Tenant": school, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const signInToken = async (school: string, username: string, password: string) => (await call(school, "POST", "/auth/login", { username, password }, "")).access_token as string;
const rupees = (minor: number) => `Rs ${String(Math.floor(minor / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;

async function makeLogin(school: string, guardian: string) {
  const username = `m5-${school}-${RUN}`;
  const made = await call(school, "POST", `/students/guardians/${guardian}/login`, { username });
  const temporary = made.temporary_password as string;
  await call(school, "POST", "/auth/change-password", { current_password: temporary, new_password: OWN }, await signInToken(school, username, temporary));
  parents[school] = { username };
}

async function newStudent(school: string, first: string, extra: Record<string, unknown>) {
  const branch = (await call(school, "GET", "/branches")).find((b: { is_main: boolean }) => b.is_main).id;
  return call(school, "POST", "/students", { first_name: first, last_name: RUN, branch_id: branch, ...extra });
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  for (const s of ["al-noor", "city-grammar"]) tokens[s] = await signInToken(s, "admin", PW);

  // A seeded student who owes money: collect Rs 100 and reverse it, so there is a reversed receipt.
  const owing: string[] = [];
  for (const s of (await call("al-noor", "GET", "/students?page_size=50")).items as { id: string }[]) {
    if ((await call("al-noor", "GET", `/fees/students/${s.id}`)).balance_minor > 100_00) owing.push(s.id);
    if (owing.length === 2) break;
  }
  expect(owing.length, "the seed has students who owe fees").toBe(2);
  const studentId = owing[0]!;
  const taken = await call("al-noor", "POST", "/fees/payments", { student_id: studentId, amount_minor: 100_00, method: "cash", idempotency_key: randomUUID() });
  await call("al-noor", "POST", `/fees/payments/${taken.id ?? taken.payment_id}/reverse`, { reason: "secret office reason" });
  const student = await call("al-noor", "GET", `/students/${studentId}`);
  paying = { id: studentId, name: [student.first_name, student.last_name].filter(Boolean).join(" "), receipt: taken.receipt_no, due: (await call("al-noor", "GET", `/fees/students/${studentId}`)).balance_minor };

  await call("al-noor", "POST", `/students/${studentId}/guardians`, { first_name: "Faisal", last_name: RUN, relation: "other" });
  const guardian = (await call("al-noor", "GET", `/students/${studentId}`)).guardians.find((g: { last_name: string }) => g.last_name === RUN).id;
  const sibling = await newStudent("al-noor", "Newchild", { family_id: student.family.id, guardians: [] });
  fresh = { id: sibling.id, name: `Newchild ${RUN}` };
  await call("al-noor", "POST", `/students/${sibling.id}/guardians/${guardian}`);
  await makeLogin("al-noor", guardian);
  otherChild = owing[1]!;

  const cg = await newStudent("city-grammar", "Citychild", { guardians: [{ first_name: "Faisal", last_name: RUN, relation: "father" }] });
  await makeLogin("city-grammar", cg.guardians[0].id);
});

test.afterAll(async () => {
  await api.dispose();
});

async function signIn(page: Page, school: string) {
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(parents[school]!.username);
  await page.getByLabel("Password", { exact: true }).fill(OWN);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/parent$/);
}

const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
const choose = (page: Page, name: string) => page.getByRole("navigation", { name: "Choose child" }).getByRole("link", { name }).click();
const menu = (page: Page, name: string) => page.getByRole("navigation", { name: "Menu" }).locator("visible=true").getByRole("link", { name });

test("home shows each child's day and fees, and follows the chosen child", async ({ page }) => {
  await signIn(page, "al-noor");
  await choose(page, paying.name);
  await expect(page.getByTestId("child-card")).toContainText(paying.name);
  await expect(page.getByTestId("today-card")).toContainText("Not marked yet today.");
  const fees = page.getByTestId("fees-card");
  await expect(fees.getByTestId("due-amount")).toHaveText(rupees(paying.due));
  await expect(fees).toContainText("Overdue: Rs");
  await noSideScroll(page);
  await shot(page, "home");

  await choose(page, fresh.name);
  await expect(page).toHaveURL(new RegExp(`child=${fresh.id}`));
  await expect(page.getByTestId("child-card")).toContainText("Not in a class this year");
  await expect(fees).toContainText("No fees to pay right now.");

  // The menu keeps the chosen child.
  await menu(page, "Fees").click();
  await expect(page.getByText("No fee challans yet.")).toBeVisible();
  await expect(page.getByText("No payments yet.")).toBeVisible();
  await noSideScroll(page);
  await menu(page, "Attendance").click();
  await expect(page.getByText(`${fresh.name} is not in a class this school year.`)).toBeVisible();
  await expect(page.getByText("No attendance marked in this month.")).toBeVisible();
  await noSideScroll(page);

  // Nothing is kept in the browser.
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]))).not.toContain("child");
});

test("attendance by month: marks, empty days and the ends of the school year", async ({ page }) => {
  await signIn(page, "al-noor");
  await page.goto(`/parent/attendance?child=${paying.id}`);
  const calendar = page.getByTestId("calendar");
  await expect(calendar).toBeVisible();
  const token = await signInToken("al-noor", parents["al-noor"]!.username, OWN);
  const month = await call("al-noor", "GET", `/parent/children/${paying.id}/attendance`, undefined, token);
  for (const [status, count] of Object.entries(month.totals))
    await expect(page.getByTestId("totals").locator("li").filter({ hasText: new RegExp(`^${status} `) })).toContainText(`: ${count}`);
  const marked = Object.keys(month.days);
  expect(marked.length).toBeGreaterThan(0);
  await expect(calendar.getByRole("img", { name: /: no attendance$/ }).first()).toBeVisible();
  await expect(calendar.getByRole("img", { name: /: (Present|Absent|Late|Leave|Half day)$/ })).toHaveCount(marked.length);
  await expect(page.getByRole("link", { name: "Next month" })).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "attendance");

  if (month.first_month < month.last_month) {
    await page.getByRole("link", { name: "Previous month" }).click();
    await expect(page).toHaveURL(/month=\d{4}-\d{2}/);
    await expect(page.getByRole("link", { name: "Next month" })).toBeVisible();
  }
  await page.goto(`/parent/attendance?child=${paying.id}&month=1999-01`);
  await expect(page).not.toHaveURL(/month=/);
  await expect(calendar).toBeVisible();
});

test("fees: challans, detail, a reversed payment and the PDF", async ({ page }) => {
  await signIn(page, "al-noor");
  await page.goto(`/parent/fees?child=${paying.id}`);
  await expect(page.getByTestId("due-amount")).toHaveText(rupees(paying.due));

  const receipt = page.getByTestId("payment").filter({ hasText: paying.receipt });
  await expect(receipt).toHaveAttribute("data-reversed", "true");
  await expect(receipt).toContainText("Reversed. This payment was cancelled.");
  await expect(receipt.getByText("Rs 100", { exact: true })).toHaveCSS("text-decoration-line", "line-through");
  await expect(page.getByTestId("payment").filter({ hasText: paying.receipt })).toHaveCount(1);
  expect(await page.content()).not.toContain("secret office reason");
  await noSideScroll(page);
  await shot(page, "fees");

  await page.locator("#challans a").first().click();
  await expect(page).toHaveURL(/\/parent\/fees\/[0-9a-f-]{36}\?child=/);
  await expect(page.getByTestId("lines")).toContainText("Total to pay with this challan");
  await noSideScroll(page);
  await shot(page, "challan");

  const button = page.getByRole("button", { name: "Download PDF" });
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  await expect(page.getByRole("link", { name: "Save the PDF" })).toBeVisible();

  const challanUrl = page.url();
  for (const [status, text] of [[429, "Your last PDF is still being made."], [503, "busy printing"]] as const) {
    await page.route("**/parent/fees/pdf?*", (route) => route.fulfill({ status }));
    await page.reload();
    await button.click();
    await expect(page.getByRole("alert").filter({ hasText: text })).toBeVisible();
    await noSideScroll(page);
    await page.unroute("**/parent/fees/pdf?*");
    const [again] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Try again" }).click()]);
    expect(again.suggestedFilename()).toMatch(/\.pdf$/);
  }

  // Another family's child: the same challan address shows nothing, and the PDF is refused.
  const url = new URL(challanUrl);
  url.searchParams.set("child", otherChild);
  await page.goto(url.toString());
  await expect(page.getByText("Page not found")).toBeVisible();
  await expect(page.getByTestId("lines")).toHaveCount(0);
  const refused = await page.request.get(`/parent/fees/pdf?child=${otherChild}&challan=${url.pathname.split("/").pop()}`);
  expect(refused.status()).toBe(404);
  // On a list page an unknown child is only ever the parent's own first child.
  await page.goto(`/parent/fees?child=${otherChild}`);
  await expect(page.locator("main")).toContainText(RUN);
});

test("a module that is off is not there at all", async ({ page }) => {
  await signIn(page, "city-grammar");
  await expect(page.getByTestId("today-card")).toContainText("Not marked yet today.");
  await expect(page.getByTestId("fees-card")).toHaveCount(0);
  await expect(menu(page, "Attendance")).toBeVisible();
  await expect(page.getByRole("link", { name: /fees|challans/i })).toHaveCount(0);
  await noSideScroll(page);
  await page.goto("/parent/fees");
  await expect(page.getByText("Page not found")).toBeVisible();
  await page.goto(`/parent/fees/${randomUUID()}`);
  await expect(page.getByText("Page not found")).toBeVisible();
});
