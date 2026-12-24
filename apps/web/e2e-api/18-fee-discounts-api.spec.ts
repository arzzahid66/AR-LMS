import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M4 discounts through the screens, at 360px: ask, approve / reject / end, the school limit, preview with a
// held student, challan with discount and previous balance lines, zero-total challan, receipt, role editor.
// Money rows cannot be deleted, so everything is written in city-grammar; its fees module and discount limit
// are put back as they were found.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const CLASS = `Disc ${RUN}`;
const TUITION = `Disc tuition ${RUN}`;
const SIB = `Sana ${RUN}`; // 10%, within the limit
const HALF = `Hamid ${RUN}`; // 50%, approved by the principal
const HELD = `Hina ${RUN}`; // fixed, held once the limit drops
const FREE = `Faiz ${RUN}`; // full waiver

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

const tokens = {} as Record<"admin" | "accountant" | "principal", string>;
const students: Record<string, string> = {};
let classId = "";
let headId = "";
let thisMonth = "";
let lastMonth = "";
let today = "";
let limitBefore = 0;
let restoreFees: (() => Promise<void>) | null = null;

function send(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown) {
  const headers: Record<string, string> = { "X-Tenant": S };
  if (token) headers.Authorization = `Bearer ${token}`;
  return request.fetch(`${API}/api/v1${path}`, { method, headers, data });
}
async function call(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown) {
  const res = await send(request, token, method, path, data);
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}

function totp(): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [..."JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"].map((c) => A.indexOf(c).toString(2).padStart(5, "0")).join(""); // seed fixture
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(msg).digest();
  return String((h.readUInt32BE(h[h.length - 1]! & 0xf) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Switch module `fees` on for city-grammar if it is off; returns how to put it back. */
async function feesOn(request: APIRequestContext): Promise<(() => Promise<void>) | null> {
  let token = "";
  for (let attempt = 0; attempt < 3 && !token; attempt++) {
    const step = await request.post(`${PLAT}/platform/v1/auth/login`, { data: { email: "super@fss.localhost", password: "fss-dev-super-2026" } });
    expect(step.status()).toBe(200);
    const res = await request.post(`${PLAT}/platform/v1/auth/totp`, { data: { challenge_token: (await step.json()).challenge_token, code: totp() } });
    if (res.ok()) token = (await res.json()).access_token;
    else await new Promise((done) => setTimeout(done, 31_000 - (Date.now() % 30_000))); // code already used
  }
  expect(token, "platform sign-in").not.toBe("");
  const headers = { Authorization: `Bearer ${token}` };
  const list = await (await request.get(`${PLAT}/platform/v1/schools`, { headers })).json();
  const school = ((list.items ?? list) as { id: string; slug: string }[]).find((s) => s.slug === S)!;
  const detail = await (await request.get(`${PLAT}/platform/v1/schools/${school.id}`, { headers })).json();
  const fees = (detail.modules as { module_key: string; enabled: boolean; limits: Record<string, unknown> }[]).find((m) => m.module_key === "fees")!;
  if (fees.enabled) return null;
  const set = async (enabled: boolean) => {
    const res = await request.put(`${PLAT}/platform/v1/schools/${school.id}/modules/fees`, { headers, data: { enabled, limits: fees.limits } });
    expect(res.status(), `set fees=${enabled}`).toBe(200);
  };
  await set(true);
  return () => set(false);
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(150_000);
  const r = await playwright.request.newContext();
  restoreFees = await feesOn(r);
  for (const who of ["admin", "accountant", "principal"] as const) {
    tokens[who] = (await call(r, null, "POST", "/auth/login", { username: who, password: PW })).access_token;
  }
  limitBefore = (await call(r, tokens.admin, "GET", "/fees/discount-settings")).limit_pct;
  await call(r, tokens.admin, "PUT", "/fees/discount-settings", { limit_pct: 0 });
  const branch = ((await call(r, tokens.admin, "GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;
  classId = (await call(r, tokens.admin, "POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch })).id;
  const section = (await call(r, tokens.admin, "POST", "/students/sections", { name: "A", class_id: classId })).id;
  for (const [i, name] of [SIB, HALF, HELD, FREE].entries()) {
    const [first_name, last_name] = name.split(" ");
    const guardians = [{ first_name: "Guardian", relation: "father" }];
    students[name] = (await call(r, tokens.admin, "POST", "/students", { first_name, last_name, section_id: section, roll_no: i + 1, guardians })).id;
  }
  headId = (await call(r, tokens.admin, "POST", "/fees/heads", { name: TUITION, frequency: "monthly" })).id;
  await call(r, tokens.admin, "PUT", `/fees/structures/${classId}`, { items: [{ fee_head_id: headId, amount_minor: 100050 }] });
  today = (await call(r, tokens.admin, "GET", "/fees/collections/today")).date;
  thisMonth = today.slice(0, 7);
  const before = new Date(`${thisMonth}-15T00:00:00Z`);
  before.setUTCMonth(before.getUTCMonth() - 1);
  lastMonth = before.toISOString().slice(0, 7);
  // `r` stays open: restoreFees uses it.
});

test.afterAll(async ({ playwright }) => {
  const r = await playwright.request.newContext();
  if (tokens.admin) await call(r, tokens.admin, "PUT", "/fees/discount-settings", { limit_pct: limitBefore });
  await restoreFees?.();
  await r.dispose();
});

async function signIn(page: Page, username: string) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}
const main = (page: Page) => page.locator("main");
const noHScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `side scroll on ${page.url()}`).toBe(true);
/** Every button, box and tab in the page is at least 44px tall. */
const bigTargets = async (page: Page) =>
  expect(
    await page.locator('main button:visible, main input:visible:not([type="checkbox"]):not([type="hidden"]), main select:visible, main nav a:visible').evaluateAll((els) =>
      els.filter((el) => el.getBoundingClientRect().height < 43.5).map((el) => el.outerHTML.slice(0, 120)),
    ),
  ).toEqual([]);
async function line(page: Page, label: string | RegExp, value: string) {
  const row = main(page).locator("dl > div").filter({ has: page.locator("dt", { hasText: label }) }).first();
  await expect(row.locator("dd")).toHaveText(value);
}
const card = (page: Page, student: string) => main(page).getByRole("article", { name: new RegExp(`^${student}:`) });
const result = (page: Page) => page.getByTestId("discount-result");

async function openForm(page: Page, who: string) {
  await page.goto(`/admin/fees/students/${students[who]}`);
  await page.getByRole("button", { name: "Ask for a discount" }).click();
  await page.getByLabel("Fee head").selectOption(headId);
}
async function save(page: Page, reason: string) {
  await page.getByLabel("Reason", { exact: true }).fill(reason);
  await page.getByRole("button", { name: "Save discount" }).click();
}
async function setLimit(page: Page, value: string) {
  await page.goto("/admin/fees/discounts");
  await page.getByLabel("Limit in percent").fill(value);
  await page.getByRole("button", { name: "Save limit" }).click();
}
async function generate(page: Page, month: string) {
  await page.goto("/admin/fees/generate");
  await page.getByRole("combobox", { name: /^Class/ }).selectOption({ label: CLASS });
  await page.getByRole("textbox", { name: "Month", exact: true }).fill(month);
  await page.getByLabel("Due date").fill(today);
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("heading", { name: "Check before creating" })).toBeVisible();
}
const challanOf = async (request: APIRequestContext, who: string, month: string) => {
  const s = await call(request, tokens.admin, "GET", `/fees/students/${students[who]}`);
  return (s.challans as { id: string; period: string; status: string }[]).find((c) => c.period === month && c.status !== "void")!;
};

const challanNo = async (request: APIRequestContext, who: string, month: string) =>
  ((await challanOf(request, who, month)) as unknown as { challan_no: string }).challan_no;

test("school limit: only an approver sees the form; the principal sets 10%", async ({ page }) => {
  await signIn(page, "accountant");
  await page.goto("/admin/fees");
  await page.getByRole("link", { name: /^Discounts/ }).click();
  await expect(main(page)).toContainText("The limit is 0%, so every discount needs approval.");
  await expect(page.getByLabel("Limit in percent")).toHaveCount(0);

  await signIn(page, "principal");
  await setLimit(page, "101");
  await expect(main(page)).toContainText("Enter a whole number from 0 to 100.");
  await setLimit(page, "10");
  await expect(main(page)).toContainText("Discounts up to 10% of the class fee apply at once.");
  await expect(page.getByLabel("Limit in percent")).toHaveValue("10");
  await noHScroll(page);
  await bigTargets(page);
});

test("ask: the form says what will happen, and the result matches", async ({ page }) => {
  await signIn(page, "accountant");
  await openForm(page, SIB);
  await page.getByLabel("Percent (1 to 100)").fill("10");
  await expect(result(page)).toContainText("Applies at once");
  await expect(result(page)).toContainText("-Rs 100.05");
  await expect(result(page)).toContainText("Rs 900.45");
  await page.getByLabel("Percent (1 to 100)").fill("11");
  await expect(result(page)).toContainText("Needs approval");
  await page.getByLabel("Percent (1 to 100)").fill("10");
  await noHScroll(page);
  await bigTargets(page);
  await save(page, "Sibling");
  await expect(main(page).getByRole("status")).toContainText("Discount saved and active.");
  await expect(main(page)).toContainText("Approved automatically");

  // The same months again: refused in plain words.
  await openForm(page, SIB);
  await page.getByLabel("Percent (1 to 100)").fill("5");
  await save(page, "Twice");
  await expect(main(page)).toContainText("Another discount of this fee head already covers some of these months.");

  await openForm(page, HALF);
  await page.getByLabel("Percent (1 to 100)").fill("50");
  await expect(result(page)).toContainText("Needs approval");
  await save(page, "Scholarship");
  await expect(main(page).getByRole("status")).toContainText("waiting for approval");
  await expect(main(page)).toContainText("The person who asked can never approve their own request.");
  await expect(main(page).getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Withdraw request" })).toBeVisible();

  await openForm(page, HELD);
  await page.getByLabel("Discount type").selectOption("fixed");
  await page.getByLabel("Amount off each time (Rs)").fill("100.001");
  await save(page, "Staff child");
  await expect(main(page)).toContainText("Use at most 2 digits after the point");
  await page.getByLabel("Amount off each time (Rs)").fill("100");
  await expect(result(page)).toContainText("Applies at once");
  await expect(result(page)).toContainText("Rs 900.50");
  await page.getByRole("button", { name: "Save discount" }).click();
  await expect(main(page).getByRole("status")).toContainText("Discount saved and active.");

  await openForm(page, FREE);
  await page.getByLabel("Discount type").selectOption("waiver");
  await page.getByLabel("First month").fill(lastMonth);
  await expect(result(page)).toContainText("Needs approval");
  await expect(result(page)).toContainText("Rs 0");
  await save(page, "Orphan");
  await expect(main(page).getByRole("status")).toContainText("waiting for approval");
});

test("approve and reject with a reason; nobody decides their own request", async ({ page, request }) => {
  const waiting = (await call(request, tokens.principal, "GET", "/fees/discounts?status=pending&page_size=1")).pending_count as number;
  await signIn(page, "principal");
  await page.goto("/admin/fees");
  await page.getByRole("link", { name: `Discounts (${waiting} waiting)` }).click();
  await expect(main(page).getByRole("link", { name: `Waiting for approval (${waiting})` })).toHaveAttribute("aria-current", "page");
  await noHScroll(page);
  await bigTargets(page);

  await card(page, HALF).getByRole("button", { name: "Approve" }).click();
  await card(page, HALF).getByRole("button", { name: "Confirm approval" }).click();
  await expect(card(page, HALF)).toBeVisible(); // the reason is required
  await card(page, HALF).getByLabel("Reason").fill("Merit");
  await card(page, HALF).getByRole("button", { name: "Confirm approval" }).click();
  await expect(main(page).getByRole("status")).toContainText("Discount approved.");
  await expect(card(page, HALF)).toHaveCount(0);

  await card(page, FREE).getByRole("button", { name: "Approve" }).click();
  await card(page, FREE).getByLabel("Reason").fill("Board decision");
  await card(page, FREE).getByRole("button", { name: "Confirm approval" }).click();
  await expect(card(page, FREE)).toHaveCount(0);

  // The principal's own request: told why, no approve button.
  await openForm(page, SIB);
  await page.getByLabel("First month").fill("2027-02");
  await page.getByLabel("Last month").fill("2027-02");
  await page.getByLabel("Percent (1 to 100)").fill("5");
  // The principal set the limit, so even a small request of theirs waits: said before saving.
  await expect(result(page)).toContainText("you set the school's limit");
  await page.getByLabel("Percent (1 to 100)").fill("80");
  await save(page, "My own request");
  await expect(main(page).getByRole("status")).toContainText("waiting for approval");
  await page.goto("/admin/fees/discounts");
  await expect(card(page, SIB)).toContainText("You asked for this discount, so you cannot approve it.");
  await expect(card(page, SIB).getByRole("button", { name: "Approve" })).toHaveCount(0);

  await signIn(page, "admin");
  await page.goto("/admin/fees/discounts");
  await card(page, SIB).getByRole("button", { name: "Reject" }).click();
  await card(page, SIB).getByLabel("Reason").fill("Not this year");
  await card(page, SIB).getByRole("button", { name: "Confirm rejection" }).click();
  await expect(main(page).getByRole("status")).toContainText("Request rejected.");
  await page.goto(`/admin/fees/discounts?student=${students[SIB]}`);
  await expect(card(page, SIB)).toHaveCount(2);
  await expect(main(page)).toContainText("Not this year");
});

test("generate: per student totals, a held student with the reason and a link, zero total", async ({ page, request }) => {
  await signIn(page, "accountant");
  await generate(page, lastMonth);
  await expect(main(page).getByRole("listitem").filter({ hasText: FREE })).toContainText("Nothing to pay");
  await page.getByRole("button", { name: "Create challans: 4" }).click();
  await expect(page.getByRole("status")).toContainText("Challans created: 4.");

  await signIn(page, "principal");
  await setLimit(page, "5");
  await expect(main(page)).toContainText("Discounts up to 5%");

  await signIn(page, "accountant");
  await generate(page, thisMonth);
  const row = (who: string) => main(page).locator("details li").filter({ hasText: who });
  await expect(row(SIB)).toContainText("Rs 900.45");
  await expect(row(SIB)).toContainText(`Discount on ${TUITION}: -Rs`);
  await expect(row(HALF)).toContainText("Rs 500.25");
  await expect(row(HELD)).toContainText("Held");
  await expect(main(page).getByRole("alert").filter({ hasText: "These students get no challan" })).toContainText("now above the school's limit");
  await line(page, "Held, not created", "1");
  await line(page, /^Total$/, "Rs 1,400.70");
  await noHScroll(page);
  await page.getByRole("link", { name: new RegExp(`^${HELD}: see the discount`) }).click();
  await expect(card(page, HELD)).toContainText("Held: this discount is now above the school's limit");

  await generate(page, thisMonth);
  await page.getByRole("button", { name: "Create challans: 3" }).click();
  await expect(page.getByRole("status")).toContainText("Challans created: 3. Total Rs 1,400.70.");
  await expect(main(page)).toContainText("Not created because a discount is held: 1");
  expect(await challanOf(request, HELD, thisMonth)).toBeUndefined();

  // End it from the list: it leaves the active tab.
  await page.goto(`/admin/fees/discounts?tab=active&student=${students[HELD]}`);
  await card(page, HELD).getByRole("button", { name: "End discount" }).click();
  await card(page, HELD).getByLabel("Reason").fill("Ask again");
  await card(page, HELD).getByRole("button", { name: "Confirm end" }).click();
  await expect(main(page).getByRole("status")).toContainText("Discount ended.");
  await expect(card(page, HELD)).toHaveCount(0);
});

test("challan: discount line, previous balance and live total payable; receipt shows the discount", async ({ page, request }) => {
  await signIn(page, "accountant");
  const current = await challanOf(request, SIB, thisMonth);
  await page.goto(`/admin/fees/challans/${current.id}`);
  await line(page, `Discount: ${TUITION}`, "-Rs 100.05");
  await line(page, "This month's total", "Rs 900.45");
  await expect(main(page)).toContainText("Previous balance when this challan was issued");
  await line(page, "Total payable now", "Rs 1,900.95"); // 900.45 + last month's 1,000.50
  await expect(main(page)).not.toContainText("Earlier months have changed");
  await noHScroll(page);

  // Printed: the school's name, without the buttons.
  await page.emulateMedia({ media: "print" });
  const slip = page.getByRole("article", { name: "Fee challan" });
  await expect(slip).toContainText("City Grammar");
  await expect(slip).toContainText("Total payable");
  await expect(page.getByRole("button", { name: "Print challan" })).toBeHidden();
  await expect(page.getByRole("link", { name: "Collect fee" })).toBeHidden();
  await page.emulateMedia({ media: "screen" });

  await page.getByRole("link", { name: "Collect fee" }).click();
  await page.getByLabel("Amount received (Rs)").fill("1900.95");
  await page.getByRole("button", { name: "Check payment" }).click();
  await page.getByRole("button", { name: /^Save payment of/ }).click();
  await expect(page).toHaveURL(/\/admin\/fees\/receipts\//);
  await line(page, `Discount: ${TUITION}`, "-Rs 100.05");
  await line(page, "Month total after discount", "Rs 900.45");
  await line(page, "Amount paid", "Rs 1,900.95");
  await noHScroll(page);

  // The earlier month was paid after this challan was issued: the stored line stays, the amount due is live.
  await page.goto(`/admin/fees/challans/${current.id}`);
  await line(page, `(${(await challanNo(request, SIB, lastMonth))})`, "Rs 1,000.50");
  await line(page, "Earlier months still unpaid", "Rs 0");
  await line(page, "Total payable now", "Rs 0");
  await expect(main(page)).toContainText("Earlier months have changed since this challan was issued.");
});

test("a zero-total challan reads nothing to pay, with no collect button, and can be voided", async ({ page, request }) => {
  const current = await challanOf(request, FREE, thisMonth);
  expect(current.status).toBe("paid");
  await signIn(page, "principal");
  await page.goto(`/admin/fees/challans/${current.id}`);
  await expect(main(page).getByText("Nothing to pay", { exact: true }).first()).toBeVisible();
  await line(page, "This month's total", "Rs 0");
  await expect(page.getByRole("link", { name: "Collect fee" })).toHaveCount(0);
  await page.getByRole("button", { name: "Void challan" }).click();
  await page.getByLabel("Reason", { exact: true }).fill("Test void");
  await page.getByRole("button", { name: "Confirm void" }).click();
  await expect(main(page)).toContainText("This challan was voided. Reason: Test void");
});

test("the role editor keeps fees.waive and fees.approve on save", async ({ page, request }) => {
  const before = ["fees.approve", "fees.view", "fees.waive"];
  const role = await call(request, tokens.admin, "POST", "/roles", { key: `e2e_disc_${RUN}`, name: `Discount role ${RUN}`, permissions: before });
  await signIn(page, "admin");
  await page.goto(`/admin/settings/roles/${role.id}`);
  await expect(page.getByRole("checkbox", { name: "Fees: Ask for discounts" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Fees: Approve discounts" })).toBeChecked();
  await noHScroll(page);
  await page.getByRole("checkbox", { name: "Fees: Manage" }).check();
  await page.getByRole("button", { name: "Save permissions" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  const saved = (await call(request, tokens.admin, "GET", `/roles/${role.id}`)) as { permissions: string[] };
  expect([...saved.permissions].sort()).toEqual(["fees.approve", "fees.manage", "fees.view", "fees.waive"]);
  await call(request, tokens.admin, "DELETE", `/roles/${role.id}`);
});
