import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M4 fees through the screens, at 360px: setup, generate, partial then full collection, receipt, double tap,
// dropped connection, over-payment, reversal, void, defaulters, role editor.
// Money rows cannot be deleted, so everything is written in city-grammar; al-noor is only read.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const CLASS = `Fee ${RUN}`;
const TUITION = `Tuition ${RUN}`;
const EXAM = `Exam ${RUN}`;
const ONE = `Amna ${RUN}`;
const TWO = `Basit ${RUN}`;
const THREE = `Careem ${RUN}`;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

let admin = "";
let today = "";
const students: Record<string, string> = {};
let restoreFees: (() => Promise<void>) | null = null;
let firstReceipt = "";

function send(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) {
  const headers: Record<string, string> = { "X-Tenant": school };
  if (token) headers.Authorization = `Bearer ${token}`;
  return request.fetch(`${API}/api/v1${path}`, { method, headers, data });
}
async function call(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) {
  const res = await send(request, token, method, path, data, school);
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
}
const login = async (r: APIRequestContext, username: string, school = S) =>
  (await call(r, null, "POST", "/auth/login", { username, password: PW }, school)).access_token as string;
const feesOf = (r: APIRequestContext, who: string) => call(r, admin, "GET", `/fees/students/${students[who]}`);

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
  test.setTimeout(120_000);
  const r = await playwright.request.newContext();
  restoreFees = await feesOn(r);
  admin = await login(r, "admin");
  const branch = ((await call(r, admin, "GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;
  const klass = await call(r, admin, "POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch });
  const section = (await call(r, admin, "POST", "/students/sections", { name: "A", class_id: klass.id })).id as string;
  for (const [i, name] of [ONE, TWO, THREE].entries()) {
    const [first_name, last_name] = name.split(" ");
    const guardians = [{ first_name: "Guardian", relation: "father" }];
    const student = await call(r, admin, "POST", "/students", { first_name, last_name, section_id: section, roll_no: i + 1, guardians });
    students[name] = student.id;
  }
  today = (await call(r, admin, "GET", "/fees/collections/today")).date;
});

test.afterAll(async () => {
  await restoreFees?.();
});

async function signIn(page: Page, username: string, school = S) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(home|parent)$/);
}
const main = (page: Page) => page.locator("main");
const noHScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `side scroll on ${page.url()}`).toBe(true);
const receipt = (page: Page) => page.getByRole("article", { name: "Fee receipt" });
const collectUrl = (who: string) => `/admin/fees/collect?student=${students[who]}`;
const amountBox = (page: Page) => page.getByLabel("Amount received (Rs)");
const saveButton = (page: Page) => page.getByRole("button", { name: /^Save payment of/ });

async function check(page: Page, amount: string) {
  await amountBox(page).fill(amount);
  await page.getByRole("button", { name: "Check payment" }).click();
}

test("setup: add fee heads and set the class fees", async ({ page }) => {
  await signIn(page, "accountant");
  await page.getByRole("link", { name: "Fees", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Fees", exact: true })).toBeVisible();
  await noHScroll(page);
  await page.getByRole("link", { name: "Class fees" }).click();

  for (const [name, frequency] of [[TUITION, "monthly"], [EXAM, "annual"]] as const) {
    const form = page.locator("form").filter({ hasText: "Add a fee head" });
    await form.getByLabel("Fee head name").fill(name);
    await form.getByLabel("How often").selectOption(frequency);
    await form.getByRole("button", { name: "Add fee head" }).click();
    await expect(main(page).getByRole("listitem").filter({ hasText: name })).toBeVisible();
  }

  await main(page).locator("summary").filter({ hasText: CLASS }).click();
  const fees = page.getByRole("form", { name: `Fees of ${CLASS}` });
  await fees.getByLabel(`${TUITION} (`).fill("1500.505");
  await fees.getByRole("button", { name: "Save class fees" }).click();
  await expect(fees.getByText("Use at most 2 digits after the point")).toBeVisible();
  await fees.getByLabel(`${TUITION} (`).fill("1,500");
  await fees.getByLabel(`${EXAM} (`).fill("500.5");
  await fees.getByRole("button", { name: "Save class fees" }).click();
  await expect(fees.getByText("Saved.")).toBeVisible();
  await noHScroll(page);
});

test("generate: preview, confirm, and a second run creates nothing", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto("/admin/fees/generate");
  const fill = async () => {
    await page.getByRole("combobox", { name: /^Class/ }).selectOption({ label: CLASS });
    await page.getByLabel("Due date").fill(today);
    await page.getByLabel(EXAM).check();
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByRole("heading", { name: "Check before creating" })).toBeVisible();
  };
  await fill();
  await expect(main(page)).toContainText("Rs 2,000.50");
  await expect(main(page)).toContainText("Rs 6,001.50");
  await noHScroll(page);
  expect((await feesOf(request, ONE)).challans).toHaveLength(0); // the preview writes nothing
  await page.getByRole("button", { name: "Create challans: 3" }).dblclick();
  await expect(page.getByRole("status")).toContainText("Challans created: 3. Total Rs 6,001.50.");
  await page.getByRole("button", { name: "Generate more" }).click();
  await fill();
  await expect(page.getByText("Nothing to create.")).toBeVisible();
  for (const who of [ONE, TWO, THREE]) expect((await feesOf(request, who)).challans).toHaveLength(1);
});

test("collect: find the student, part payment, receipt, then the rest", async ({ page }) => {
  await signIn(page, "accountant");
  await page.goto("/admin/fees/collect");
  await page.getByLabel("Student name, admission no. or challan no.").fill(ONE);
  await page.getByRole("button", { name: "Search" }).click();
  await main(page).getByRole("link", { name: new RegExp(ONE) }).click();
  await expect(main(page)).toContainText("Rs 2,000.50");

  await check(page, "-5");
  await expect(page.getByText("The amount cannot be negative.")).toBeVisible();
  await check(page, "۵۰۰");
  await expect(page.getByText("Use English digits 0 to 9.")).toBeVisible();
  await check(page, "500");
  await expect(main(page)).toContainText("Will remain");
  await expect(main(page)).toContainText("Rs 1,500.50");
  await noHScroll(page);
  await saveButton(page).click();

  await expect(page).toHaveURL(/\/admin\/fees\/receipts\//);
  firstReceipt = page.url();
  await expect(receipt(page)).toContainText("City Grammar");
  await expect(receipt(page)).toContainText(ONE);
  await expect(receipt(page)).toContainText("Rs 500");
  await expect(receipt(page)).toContainText("Rs 1,500.50"); // still owed
  await expect(page.getByRole("button", { name: "Print receipt" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reverse payment" })).toHaveCount(0); // accountant
  await noHScroll(page);

  await page.goto(collectUrl(ONE));
  await page.getByRole("button", { name: "Full", exact: true }).click();
  await page.getByLabel("Paid by").selectOption("bank");
  await page.getByRole("button", { name: "Check payment" }).click();
  await expect(page.getByText("Enter the deposit slip or transaction number.")).toBeVisible();
  await page.getByLabel("Reference").fill(`SLIP-${RUN}`);
  await page.getByRole("button", { name: "Check payment" }).click();
  await saveButton(page).click();
  await expect(page).toHaveURL(/\/admin\/fees\/receipts\//);
  await expect(receipt(page)).toContainText("Rs 1,500.50");
  await expect(receipt(page)).toContainText(`SLIP-${RUN}`);
  await page.getByRole("link", { name: "Student fee history" }).click();
  await expect(main(page).getByText("Paid", { exact: true })).toBeVisible();
  await expect(main(page)).toContainText("Total balanceRs 0");
  await noHScroll(page);
});

test("double tap on a slow connection gives one payment", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(collectUrl(TWO));
  await check(page, "100");
  let posts = 0;
  await page.route("**/*", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts++;
    await new Promise((done) => setTimeout(done, 1500));
    return route.continue();
  });
  await saveButton(page).dblclick();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expect(page).toHaveURL(/\/admin\/fees\/receipts\//);
  expect(posts).toBe(1);
  expect((await feesOf(request, TWO)).payments).toHaveLength(1);
});

test("dropped answer: saving again gives the same receipt, shown as reversed once it is reversed", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(collectUrl(TWO));
  await check(page, "200");
  let drop = true;
  await page.route("**/*", async (route) => {
    if (route.request().method() !== "POST" || !drop) return route.fallback();
    drop = false;
    await route.fetch(); // the server saves it
    return route.abort("connectionreset"); // the answer never arrives
  });
  await saveButton(page).click();
  await expect(main(page).getByRole("alert")).toContainText("we do not know if it was saved");
  const saved = (await feesOf(request, TWO)).payments as { id: string; amount_minor: number }[];
  expect(saved).toHaveLength(2);
  const lost = saved.find((p) => p.amount_minor === 20000)!;
  const principal = await login(request, "principal");
  await call(request, principal, "POST", `/fees/payments/${lost.id}/reverse`, { reason: "QA retry check" });

  await page.getByRole("button", { name: "Check or save this payment" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/fees/receipts/${lost.id}\\?repeat=1`));
  await expect(page.getByText("No new money was recorded now.")).toBeVisible();
  await expect(receipt(page).getByRole("alert")).toContainText("REVERSED");
  expect((await feesOf(request, TWO)).payments).toHaveLength(3); // two payments and one reversal, no more
});

test("more than the balance is refused, on screen and when someone else paid meanwhile", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(collectUrl(THREE));
  await check(page, "2001");
  await expect(page.getByText("The amount is more than the balance.")).toBeVisible();

  await check(page, "1500");
  await expect(saveButton(page)).toBeVisible();
  const accountant = await login(request, "accountant");
  await call(request, accountant, "POST", "/fees/payments", { student_id: students[THREE], amount_minor: 100000, method: "cash", idempotency_key: crypto.randomUUID() });
  await saveButton(page).click();
  const [other] = (await feesOf(request, THREE)).payments as { receipt_no: string }[];
  await expect(main(page).getByRole("alert")).toContainText("Nothing was saved. Another payment was recorded for this student first");
  await expect(main(page).getByRole("alert")).toContainText(`${other!.receipt_no}: Rs\u00a01,000, received by accountant`);
  expect((await feesOf(request, THREE)).payments).toHaveLength(1);
});

test("reversal by the principal; the accountant cannot reverse", async ({ page, request }) => {
  const accountant = await login(request, "accountant");
  const paymentId = firstReceipt.split("/").pop()!.split("?")[0];
  expect((await send(request, accountant, "POST", `/fees/payments/${paymentId}/reverse`, { reason: "not allowed" })).status()).toBe(403);

  await signIn(page, "principal");
  await page.goto(firstReceipt);
  await page.getByRole("button", { name: "Reverse payment" }).click();
  await page.getByLabel("Reason").fill("Wrong student at the counter");
  await page.getByRole("button", { name: "Confirm reversal" }).click();
  await expect(receipt(page)).toContainText("Reversal entry");
  await expect(receipt(page)).toContainText("Wrong student at the counter");
  await expect(receipt(page)).toContainText("-Rs 500");
  await page.goto(firstReceipt);
  await expect(receipt(page).getByRole("alert")).toContainText("REVERSED");
  await expect(page.getByRole("button", { name: "Reverse payment" })).toHaveCount(0);
  await noHScroll(page);
  expect((await feesOf(request, ONE)).balance_minor).toBe(50000);
});

test("void an unpaid challan with a reason", async ({ page, request }) => {
  await signIn(page, "principal");
  const [challan] = (await feesOf(request, TWO)).challans as { id: string; status: string }[];
  // TWO has one payment left (Rs 100): a partly paid challan offers no void.
  await page.goto(`/admin/fees/challans/${challan!.id}`);
  await expect(main(page).getByText("Partly paid")).toBeVisible();
  await expect(page.getByRole("button", { name: "Void challan" })).toHaveCount(0);

  const paid = (await feesOf(request, THREE)).payments[0] as { id: string };
  const principal = await login(request, "principal");
  await call(request, principal, "POST", `/fees/payments/${paid.id}/reverse`, { reason: "QA void check" });
  const [unpaid] = (await feesOf(request, THREE)).challans as { id: string }[];
  await page.goto(`/admin/fees/challans/${unpaid!.id}`);
  await page.getByRole("button", { name: "Void challan" }).click();
  await page.getByLabel("Reason").fill("Issued by mistake");
  await page.getByRole("button", { name: "Confirm void" }).click();
  await expect(main(page).getByText("This challan was voided. Reason: Issued by mistake")).toBeVisible();
  await expect(main(page).getByText("Void", { exact: true })).toBeVisible();
  await noHScroll(page);
});

test("today's collection and the challan list", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(`/admin/fees?q=${encodeURIComponent(ONE)}`);
  const now = await call(request, admin, "GET", "/fees/collections/today");
  const rupees = (minor: number) => `Rs ${Math.trunc(minor / 100).toLocaleString("en-US")}`;
  await expect(page.getByTestId("today")).toContainText(rupees(now.total_minor));
  await expect(main(page).getByRole("link", { name: new RegExp(ONE) })).toHaveCount(1);
  await noHScroll(page);
});

test("defaulters match the API (al-noor seed, read only)", async ({ page, request }) => {
  const token = await login(request, "admin", "al-noor");
  const list = await call(request, token, "GET", "/fees/defaulters", undefined, "al-noor");
  await signIn(page, "admin", "al-noor");
  await page.goto("/admin/fees/defaulters");
  await expect(page.getByTestId("defaulter-total")).toContainText(`Students: ${list.count} ·`);
  if (list.count > 0) await expect(main(page).getByRole("link", { name: list.items[0].name }).first()).toBeVisible();
  await noHScroll(page);
  // Cashiers get the full number as a link to dial (read only).
  const phones = (list.items as { guardian_phone: string | null }[]).map((d) => d.guardian_phone).filter((p): p is string => !!p);
  expect(phones.length).toBeGreaterThan(0);
  expect(phones.filter((p) => p.includes("*"))).toEqual([]);
  const links = main(page).locator('a[href^="tel:"]');
  await expect(links).toHaveCount(phones.length);
  expect((await links.evaluateAll((all) => all.map((x) => x.getAttribute("href")))).sort()).toEqual(phones.map((p) => `tel:${p}`).sort());
});

test("the role editor shows fees.reverse and keeps it on save", async ({ page, request }) => {
  const role = await call(request, admin, "POST", "/roles", { key: `e2e_fee_${RUN}`, name: `Fee checker ${RUN}`, permissions: ["fees.view", "fees.reverse"] });
  await signIn(page, "admin");
  await page.goto(`/admin/settings/roles/${role.id}`);
  const reverse = page.getByRole("checkbox", { name: "Fees: Reverse" });
  await expect(reverse).toBeChecked();
  await noHScroll(page);
  await page.getByRole("checkbox", { name: "Fees: Manage" }).check();
  await page.getByRole("button", { name: "Save permissions" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  const roles = (await call(request, admin, "GET", "/roles")) as { id: string; permissions: string[] }[];
  expect([...roles.find((r) => r.id === role.id)!.permissions].sort()).toEqual(["fees.manage", "fees.reverse", "fees.view"]);
});

test("defaulter phones by role (al-noor seed, read only): cashiers get the number in their branch only", async ({ page, request }) => {
  type Row = { student_id: string; guardian_phone: string | null };
  const list = async (who: string) =>
    (await call(request, await login(request, who, "al-noor"), "GET", "/fees/defaulters", undefined, "al-noor")).items as Row[];
  const all = await list("admin");
  const cashier = await list("accountant");
  const mainOnly = await list("accountant-main");
  expect(cashier).toEqual(all);
  expect(mainOnly.length).toBeGreaterThan(0);
  expect(mainOnly.length).toBeLessThanOrEqual(all.length);
  for (const row of mainOnly) expect(row).toEqual(all.find((a) => a.student_id === row.student_id));
  expect((await send(request, await login(request, "parent", "al-noor"), "GET", "/fees/defaulters", undefined, "al-noor")).status()).toBe(403);

  for (const [who, rows] of [["accountant", cashier], ["accountant-main", mainOnly]] as const) {
    await signIn(page, who, "al-noor");
    await page.goto("/admin/fees/defaulters");
    await expect(page.getByTestId("defaulter-total")).toContainText(`Students: ${rows.length} ·`);
    const phones = rows.map((d) => d.guardian_phone).filter((p): p is string => !!p);
    expect(phones.filter((p) => p.includes("*")), who).toEqual([]);
    await expect(main(page).locator('a[href^="tel:"]')).toHaveCount(phones.length);
  }
  await signIn(page, "parent", "al-noor");
  await page.goto("/admin/fees/defaulters");
  await expect.poll(async () => /\/(home|parent)$/.test(page.url()) || (await page.getByText("No access", { exact: true }).isVisible())).toBe(true);
  await expect(main(page).locator('a[href^="tel:"]')).toHaveCount(0);
});
