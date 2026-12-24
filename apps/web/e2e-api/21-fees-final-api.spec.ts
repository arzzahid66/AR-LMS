import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M4 final QA: one fee month with discounts, from the request to paid arrears, where the collection report,
// month summary, fee list and their CSVs are compared with the ledger to the paisa after every step. Then the
// ways people break it (two approvers, two tabs, double tap, back, signed out, no connection), who sees it
// (view only, teacher, second branch, other school, module off). Money is written only in city-grammar.

const PW = "fss-dev-pass-2026";
const USER_PW = "Qa-final-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const OTHER = "al-noor";
const RUN = Date.now().toString(36);
const CLASS = `Final ${RUN}`;
const MOVED_TO = `Final Moved ${RUN}`;
const TUITION = `Final Tuition ${RUN}`;
const TRANSPORT = `Final Transport ${RUN}`;
const T = 333333;
const R = 66668;
const FULL = T + R;
const NAMES = {
  A: `Amna ${RUN}`, // 20%: floor(66,666.6) paisa off
  B: `Bilal ${RUN}`, // full waiver of tuition
  C: `Cyrus ${RUN}`, // fixed Rs 5,000 on a Rs 3,333.33 fee
  D: `محمد عبدالرحمٰن صدیقی چوہدری Muhammad-Abdul-Rehman-Siddiqui-Chaudhry-Qureshi ${RUN}`, // 5%
  E: `Emaan ${RUN}`, // moves class
} as const;
type Who = keyof typeof NAMES;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

type Challan = { id: string; challan_no: string; period: string; status: string; total_minor: number; paid_minor: number; balance_minor: number };
type Payment = { id: string; receipt_no: string; amount_minor: number; reverses_payment_id: string | null };
type History = { balance_minor: number; challans: Challan[]; payments: Payment[] };
type Today = { date: string; total_minor: number };

const students = {} as Record<Who, string>;
const users = {} as Record<"admin" | "accountant" | "principal" | "main", string>;
const discounts = {} as Record<"A" | "B" | "C" | "D", string>;
let classId = "";
let movedClassId = "";
let movedSectionId = "";
let tuitionId = "";
let transportId = "";
let today = "";
let thisMonth = "";
let lastMonth = "";
let emptyMonth = "";
let baseline: Today;
let limitBefore = 0;
let platform: { set: (enabled: boolean) => Promise<void>; was: boolean } | null = null;
let console_: APIRequestContext | null = null;

function send(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) {
  const headers: Record<string, string> = { "X-Tenant": school };
  if (token) headers.Authorization = `Bearer ${token}`;
  return request.fetch(`${API}/api/v1${path}`, { method, headers, data });
}
async function call(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) {
  const res = await send(request, token, method, path, data, school);
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  if (res.status() === 204) return null;
  return res.headers()["content-type"]?.startsWith("text/csv") ? res.text() : res.json();
}
const status = async (request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) =>
  (await send(request, token, method, path, data, school)).status();
const login = async (r: APIRequestContext, username: string, school = S, password = PW) =>
  (await call(r, null, "POST", "/auth/login", { username, password }, school)).access_token as string;
const history = async (r: APIRequestContext, who: Who): Promise<History> => call(r, users.admin, "GET", `/fees/students/${students[who]}`);
const live = async (r: APIRequestContext, who: Who, period: string) => (await history(r, who)).challans.find((c) => c.period === period && c.status !== "void")!;
const pay = (r: APIRequestContext, student: string, amount_minor: number) =>
  send(r, users.accountant, "POST", "/fees/payments", { student_id: student, amount_minor, method: "cash", idempotency_key: crypto.randomUUID() });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const shift = (month: string, by: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7);
const rs = (minor: number) => {
  const paisa = Math.abs(minor) % 100;
  return `${minor < 0 ? "-" : ""}Rs ${Math.trunc(Math.abs(minor) / 100).toLocaleString("en-US")}${paisa ? `.${String(paisa).padStart(2, "0")}` : ""}`;
};
/** Rows of a CSV file without line breaks inside cells (ours has none). */
function csv(text: string): string[][] {
  return text.replace(/^\uFEFF/, "").trim().split(/\r?\n/).map((l) => {
    const fields: string[] = [];
    for (const m of l.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)) {
      fields.push(m[1]!.replace(/^"|"$/g, "").replace(/""/g, '"'));
      if (!m[2]) break;
    }
    return fields;
  });
}
const minor = (rupees: string) => Math.round(Number(rupees || "0") * 100);

function totp(): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [..."JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"].map((c) => A.indexOf(c).toString(2).padStart(5, "0")).join(""); // seed fixture
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(msg).digest();
  return String((h.readUInt32BE(h[h.length - 1]! & 0xf) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The console's switch for city-grammar's `fees` module, and how it was before. */
async function feesModule(request: APIRequestContext) {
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
  const set = async (enabled: boolean) => {
    const res = await request.put(`${PLAT}/platform/v1/schools/${school.id}/modules/fees`, { headers, data: { enabled, limits: fees.limits } });
    expect(res.status(), `set fees=${enabled}`).toBe(200);
  };
  return { set, was: fees.enabled };
}


/** The three reports, their CSVs and the ledger say the same thing about our five students. */
async function agree(r: APIRequestContext, step: string, expected: { billed: Record<string, number>; paid: number }) {
  const who = Object.keys(NAMES) as Who[];
  const all = await Promise.all(who.map((k) => history(r, k)));
  const challans = all.flatMap((h) => h.challans).filter((c) => c.status !== "void");
  const payments = all.flatMap((h) => h.payments);
  const net = sum(payments.map((p) => p.amount_minor));
  expect(net, `${step}: payments`).toBe(expected.paid);
  expect(sum(challans.map((c) => c.paid_minor)), `${step}: allocations`).toBe(expected.paid);
  for (const h of all) expect(h.balance_minor, `${step}: student balance`).toBe(sum(h.challans.map((c) => c.balance_minor)));
  for (const c of challans) expect(c.balance_minor, `${step}: ${c.challan_no}`).toBe(c.total_minor - c.paid_minor);

  for (const period of [lastMonth, thisMonth]) {
    const mine = challans.filter((c) => c.period === period);
    expect(sum(mine.map((c) => c.total_minor)), `${step} ${period}: billed`).toBe(expected.billed[period] ?? 0);
    const want = [mine.length, sum(mine.map((c) => c.total_minor)), sum(mine.map((c) => c.paid_minor)), sum(mine.map((c) => c.balance_minor))];
    const report = await call(r, users.admin, "GET", `/fees/reports/month?period=${period}`);
    const rows = (report.sections as { class_id: string; students: number; billed_minor: number; collected_minor: number; outstanding_minor: number }[]).filter((s) => [classId, movedClassId].includes(s.class_id));
    expect([sum(rows.map((s) => s.students)), sum(rows.map((s) => s.billed_minor)), sum(rows.map((s) => s.collected_minor)), sum(rows.map((s) => s.outstanding_minor))], `${step} ${period}: month summary`).toEqual(want);
    expect(sum((report.sections as { billed_minor: number }[]).map((s) => s.billed_minor)), `${step}: school total`).toBe(report.total.billed_minor);
    const file = csv(await call(r, users.admin, "GET", `/fees/reports/month.csv?period=${period}`)).filter((l) => l[1] === CLASS || l[1] === MOVED_TO);
    expect([sum(file.map((l) => Number(l[3]))), ...[4, 5, 6].map((i) => sum(file.map((l) => minor(l[i]!))))], `${step} ${period}: month CSV`).toEqual(want);
  }

  const cells: { challan_id: string; billed_minor: number; paid_minor: number; balance_minor: number }[] = [];
  const csvTotals = [0, 0, 0];
  for (const id of [classId, movedClassId]) {
    const list = await call(r, users.admin, "GET", `/fees/reports/fee-list?class_id=${id}`);
    const here = (list.rows as { cells: (typeof cells)[number][] }[]).flatMap((row) => row.cells).filter(Boolean);
    cells.push(...here);
    expect([list.total.billed_minor, list.total.paid_minor, list.total.balance_minor], `${step}: fee list total`).toEqual([sum(here.map((c) => c.billed_minor)), sum(here.map((c) => c.paid_minor)), sum(here.map((c) => c.balance_minor))]);
    expect(sum((list.month_totals as { balance_minor: number }[]).map((m) => m.balance_minor)), `${step}: month totals`).toBe(list.total.balance_minor);
    const last = csv(await call(r, users.admin, "GET", `/fees/reports/fee-list.csv?class_id=${id}`)).at(-1)!;
    last.slice(-3).forEach((v, i) => (csvTotals[i]! += minor(v)));
  }
  expect(cells.map((c) => [c.challan_id, c.billed_minor, c.paid_minor, c.balance_minor]).sort(), `${step}: each live challan once in the fee lists`).toEqual(challans.map((c) => [c.id, c.total_minor, c.paid_minor, c.balance_minor]).sort());
  expect(csvTotals, `${step}: fee list CSV`).toEqual([sum(challans.map((c) => c.total_minor)), expected.paid, sum(challans.map((c) => c.balance_minor))]);

  const collection = await call(r, users.admin, "GET", `/fees/reports/collection?from=${today}&to=${today}&page_size=200`);
  const lines = [...collection.lines] as { receipt_no: string; amount_minor: number }[];
  for (let page = 2; lines.length < collection.total_lines; page++) lines.push(...(await call(r, users.admin, "GET", `/fees/reports/collection?from=${today}&to=${today}&page_size=200&page=${page}`)).lines);
  const receipts = new Set(payments.map((p) => p.receipt_no));
  const ours = lines.filter((l) => receipts.has(l.receipt_no));
  expect([ours.length, sum(ours.map((l) => l.amount_minor))], `${step}: collection lines`).toEqual([payments.length, expected.paid]);
  expect(collection.totals.net_minor, `${step}: collection net = all lines`).toBe(sum(lines.map((l) => l.amount_minor)));
  expect((await call(r, users.admin, "GET", "/fees/collections/today")).total_minor - baseline.total_minor, `${step}: today's total`).toBe(expected.paid);
  const file = csv(await call(r, users.admin, "GET", `/fees/reports/collection.csv?from=${today}&to=${today}`));
  expect(minor(file.at(-1)![9]!), `${step}: collection CSV total`).toBe(collection.totals.net_minor);
}

async function addStudent(r: APIRequestContext, section: string, name: string, roll_no: number) {
  const [first_name, ...rest] = name.split(" ");
  const guardians = [{ first_name: "Guardian", relation: "father" }];
  return (await call(r, users.admin, "POST", "/students", { first_name, last_name: rest.join(" "), section_id: section, roll_no, guardians })).id as string;
}
async function newUser(r: APIRequestContext, username: string, roleId: string) {
  const user = await call(r, users.admin, "POST", "/users", { username, temporary_password: "Temp-final-pass-12345" });
  await call(r, users.admin, "POST", `/users/${user.id}/roles`, { role_id: roleId, branch_id: null });
  const first = await login(r, username, S, "Temp-final-pass-12345");
  await call(r, first, "POST", "/auth/change-password", { current_password: "Temp-final-pass-12345", new_password: USER_PW });
  return login(r, username, S, USER_PW);
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(180_000);
  const r = await playwright.request.newContext();
  console_ = await playwright.request.newContext();
  platform = await feesModule(console_);
  if (!platform.was) await platform.set(true);
  users.admin = await login(r, "admin");
  users.accountant = await login(r, "accountant");
  users.principal = await login(r, "principal");
  users.main = await login(r, "accountant-main");
  limitBefore = (await call(r, users.admin, "GET", "/fees/discount-settings")).limit_pct;
  await call(r, users.admin, "PUT", "/fees/discount-settings", { limit_pct: 0 });
  const branch = ((await call(r, users.admin, "GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;
  classId = (await call(r, users.admin, "POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch })).id;
  movedClassId = (await call(r, users.admin, "POST", "/students/classes", { name: MOVED_TO, level_order: 2, branch_id: branch })).id;
  const section = (await call(r, users.admin, "POST", "/students/sections", { name: "A", class_id: classId })).id;
  movedSectionId = (await call(r, users.admin, "POST", "/students/sections", { name: "B", class_id: movedClassId })).id;
  for (const [i, k] of (Object.keys(NAMES) as Who[]).entries()) students[k] = await addStudent(r, section, NAMES[k], i + 1);
  tuitionId = (await call(r, users.admin, "POST", "/fees/heads", { name: TUITION, frequency: "monthly" })).id;
  transportId = (await call(r, users.admin, "POST", "/fees/heads", { name: TRANSPORT, frequency: "monthly" })).id;
  const items = [{ fee_head_id: tuitionId, amount_minor: T }, { fee_head_id: transportId, amount_minor: R }];
  for (const id of [classId, movedClassId]) await call(r, users.admin, "PUT", `/fees/structures/${id}`, { items });
  baseline = await call(r, users.admin, "GET", "/fees/collections/today");
  today = baseline.date;
  thisMonth = today.slice(0, 7);
  lastMonth = shift(thisMonth, -1);
  emptyMonth = "2000-01"; // before any session, so nobody's test data is in it
  await r.dispose();
});

test.afterAll(async ({ playwright }) => {
  const r = await playwright.request.newContext();
  if (users.admin) await call(r, users.admin, "PUT", "/fees/discount-settings", { limit_pct: limitBefore });
  await r.dispose();
  if (platform) await platform.set(platform.was);
  await console_?.dispose();
});

async function signIn(page: Page, username: string, school = S, password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}
const main = (page: Page) => page.locator("main");
const card = (page: Page, who: Who) => main(page).getByRole("article", { name: new RegExp(`^${NAMES[who]}:`) });
const listFor = async (r: APIRequestContext, who: Who) =>
  (await call(r, users.admin, "GET", `/fees/discounts?student_id=${students[who]}`)).items as { id: string; status: string; decided_by_name: string | null; reason: string }[];
async function openForm(page: Page, who: Who) {
  await page.goto(`/admin/fees/students/${students[who]}`);
  await page.getByRole("button", { name: "Ask for a discount" }).click();
  await page.getByLabel("Fee head").selectOption(tuitionId);
  await page.getByLabel("Last month").fill(shift(thisMonth, 1));
  await page.getByLabel("First month").fill(lastMonth);
}
async function openApproval(page: Page, who: Who, reason: string) {
  await page.goto(`/admin/fees/discounts?student=${students[who]}&tab=pending`);
  await card(page, who).getByRole("button", { name: "Approve" }).click();
  await card(page, who).getByLabel("Reason").fill(reason);
}
const confirm = (page: Page, who: Who) => card(page, who).getByRole("button", { name: "Confirm approval" });
const errorScreen = async (page: Page) => expect(page.locator("body")).not.toContainText(/Something went wrong|Application error|Internal Server Error/);

test("requests: nothing is billed or reported before approval; double tap, back and Urdu names", async ({ page, request }) => {
  await signIn(page, "accountant");
  await openForm(page, "A");
  await page.getByLabel("Percent (1 to 100)").fill("20");
  await page.getByLabel("Reason", { exact: true }).fill("Sibling");
  await page.getByRole("button", { name: "Save discount" }).click();
  await expect(main(page).getByRole("status")).toContainText("waiting for approval");

  await openForm(page, "B");
  await page.getByLabel("Discount type").selectOption("waiver");
  await page.getByLabel("Reason", { exact: true }).fill("یتیم بچہ");
  await page.getByRole("button", { name: "Save discount" }).click();
  await expect(main(page).getByRole("status")).toContainText("waiting for approval");

  // A fixed amount above the fee: the form must not promise a negative amount.
  await openForm(page, "C");
  await page.getByLabel("Discount type").selectOption("fixed");
  await page.getByLabel("Amount off each time (Rs)").fill("5000");
  await expect(page.getByTestId("discount-result")).toContainText("Rs 0");
  await expect(page.getByTestId("discount-result")).toContainText("-Rs 3,333.33");
  await page.getByLabel("Reason", { exact: true }).fill("Staff child");
  await page.getByRole("button", { name: "Save discount" }).click();
  await expect(main(page).getByRole("status")).toContainText("waiting for approval");

  await page.goto("/admin/fees");
  await openForm(page, "D");
  await page.getByLabel("Percent (1 to 100)").fill("5");
  await page.getByLabel("Reason", { exact: true }).fill("میرٹ");
  await page.getByRole("button", { name: "Save discount" }).dblclick();
  await expect(main(page).getByRole("status")).toContainText("waiting for approval");
  await page.goBack();
  await page.goForward();
  await expect(card(page, "D")).toHaveCount(1);
  await errorScreen(page);
  for (const k of ["A", "B", "C", "D"] as const) {
    const items = await listFor(request, k);
    expect(items.map((d) => d.status), k).toEqual(["pending"]);
    discounts[k] = items[0]!.id;
  }
  await agree(request, "requested", { billed: {}, paid: 0 });
});

test("two approvers at once, the same approver in two tabs, and a double tap: one decision each", async ({ page, browser, baseURL, request }) => {
  const other = await (await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } })).newPage();
  await signIn(page, "principal");
  await signIn(other, "admin");
  await openApproval(page, "A", "Principal yes");
  await openApproval(other, "A", "Admin yes");
  await Promise.all([confirm(page, "A").click(), confirm(other, "A").click()]);
  await expect.poll(async () => (await listFor(request, "A"))[0]!.status).toBe("approved");
  const said = async (p: Page) => (await main(p).locator('[role="status"], [role="alert"]').allInnerTexts()).join(" | ");
  await expect.poll(async () => `${await said(page)} ${await said(other)}`).toContain("Discount approved.");
  await page.waitForTimeout(1500);
  const texts = [await main(page).innerText(), await main(other).innerText()];
  console.log("two approvers saw:", JSON.stringify([await said(page), await said(other)]), texts.map((t) => t.includes("Confirm approval")));
  await errorScreen(page);
  await errorScreen(other);
  await other.context().close();

  const second = await page.context().newPage();
  await openApproval(page, "B", "Tab one");
  await openApproval(second, "B", "Tab two");
  await confirm(page, "B").click();
  await expect(main(page).getByRole("status")).toContainText("Discount approved.");
  await confirm(second, "B").click();
  await second.waitForTimeout(2500);
  console.log("stale tab saw:", JSON.stringify(await said(second)), "still offers confirm:", await confirm(second, "B").count());
  await errorScreen(second);
  await expect(main(second)).not.toContainText("Discount approved.");
  // B3: the loser is told, and nothing is left to confirm until a reload.
  await expect(main(second).getByRole("alert")).toContainText("already changed by someone else");
  await expect(confirm(second, "B")).toHaveCount(0);
  await expect(card(second, "B").getByRole("button", { name: "Reload" })).toBeVisible();
  await second.close();
  expect((await listFor(request, "B"))[0]).toMatchObject({ status: "approved" });

  await openApproval(page, "C", "Double tap");
  await confirm(page, "C").dblclick();
  await expect(main(page).getByRole("status")).toContainText("Discount approved.");
  await errorScreen(page);
  await page.goBack();
  await page.waitForTimeout(1000);
  await errorScreen(page);
  await openApproval(page, "D", "Merit");
  await confirm(page, "D").click();
  await expect(main(page).getByRole("status")).toContainText("Discount approved.");
  for (const k of ["A", "B", "C", "D"] as const) expect((await listFor(request, k)).map((d) => d.status), k).toEqual(["approved"]);
  await agree(request, "approved", { billed: {}, paid: 0 });
});

const LAST = T - 66666 + R + R + R + (T - 16666 + R) + FULL;

test("first month: preview to the paisa, waiver and capped amount never go below zero", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto("/admin/fees/generate");
  await page.getByRole("combobox", { name: /^Class/ }).selectOption({ label: CLASS });
  await page.getByRole("textbox", { name: "Month", exact: true }).fill(lastMonth);
  await page.getByLabel("Due date").fill(today);
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("heading", { name: "Check before creating" })).toBeVisible();
  const row = (k: Who) => main(page).locator("details li").filter({ hasText: NAMES[k] });
  await expect(row("A")).toContainText(rs(T - 66666 + R));
  await expect(row("B")).toContainText(rs(R));
  await expect(row("C")).toContainText(`-${rs(T)}`);
  await expect(main(page)).toContainText(rs(LAST));
  await page.getByRole("button", { name: "Create challans: 5" }).dblclick();
  await expect(page.getByRole("status")).toContainText("Challans created: 5.");
  await agree(request, "generated", { billed: { [lastMonth]: LAST }, paid: 0 });
});

test("void and regenerate keeps the discount and leaves one live challan", async ({ request }) => {
  const old = await live(request, "A", lastMonth);
  await call(request, users.principal, "POST", `/fees/challans/${old.id}/void`, { reason: "QA regenerate" });
  await agree(request, "voided", { billed: { [lastMonth]: LAST - (T - 66666 + R) }, paid: 0 });
  const made = await call(request, users.accountant, "POST", "/fees/challans/generate", { class_id: classId, period: lastMonth, due_date: today });
  expect([made.created, made.total_minor]).toEqual([1, T - 66666 + R]);
  await agree(request, "regenerated", { billed: { [lastMonth]: LAST }, paid: 0 });
});

test("part payment, a full payment and its reversal", async ({ request }) => {
  expect((await pay(request, students.A, 100000)).status()).toBe(201);
  await agree(request, "part paid", { billed: { [lastMonth]: LAST }, paid: 100000 });
  const full = await pay(request, students.D, T - 16666 + R);
  expect(full.status()).toBe(201);
  const id = (await full.json()).id as string;
  await agree(request, "D paid", { billed: { [lastMonth]: LAST }, paid: 100000 + T - 16666 + R });
  await call(request, users.principal, "POST", `/fees/payments/${id}/reverse`, { reason: "Wrong student" });
  await agree(request, "D reversed", { billed: { [lastMonth]: LAST }, paid: 100000 });
});

const NOW = FULL + R + R + (T - 16666 + R) + FULL;

test("next month: ended discount, moved student and previous balance, then arrears paid at once", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(`/admin/fees/discounts?tab=active&student=${students.A}`);
  await card(page, "A").getByRole("button", { name: "End discount" }).click();
  await card(page, "A").getByLabel("Reason").fill("Sibling left school");
  await card(page, "A").getByRole("button", { name: "Confirm end" }).click();
  await expect(main(page).getByRole("status")).toContainText("Discount ended.");
  await agree(request, "ended", { billed: { [lastMonth]: LAST }, paid: 100000 });

  await call(request, users.admin, "PUT", `/students/${students.E}/enrollment`, { section_id: movedSectionId });
  await agree(request, "moved", { billed: { [lastMonth]: LAST }, paid: 100000 });
  for (const id of [classId, movedClassId]) await call(request, users.accountant, "POST", "/fees/challans/generate", { class_id: id, period: thisMonth, due_date: today });
  await agree(request, "second month", { billed: { [lastMonth]: LAST, [thisMonth]: NOW }, paid: 100000 });
  const owedA = T - 66666 + R - 100000;
  for (const [k, total, before] of [["A", FULL, owedA], ["E", FULL, FULL], ["D", T - 16666 + R, T - 16666 + R]] as const) {
    const c = await call(request, users.admin, "GET", `/fees/challans/${(await live(request, k, thisMonth)).id}`);
    expect([c.total_minor, sum((c.previous_balances as { balance_minor: number }[]).map((p) => p.balance_minor)), c.total_payable_minor], k).toEqual([total, before, total + before]);
  }
  // The moved student: the old month stays with the old class, the new one with the new class.
  const listOf = async (id: string) => ((await call(request, users.admin, "GET", `/fees/reports/fee-list?class_id=${id}`)).rows as { student_id: string; cells: unknown[] }[]).find((x) => x.student_id === students.E)!;
  for (const id of [classId, movedClassId]) expect((await listOf(id)).cells.filter(Boolean)).toHaveLength(1);

  expect((await pay(request, students.A, owedA + FULL + 1)).status()).toBe(409);
  expect((await pay(request, students.A, owedA + FULL)).status()).toBe(201);
  const paid = 100000 + owedA + FULL;
  await agree(request, "arrears paid", { billed: { [lastMonth]: LAST, [thisMonth]: NOW }, paid });

  // B2: the receipt that finishes A's part-paid month reads as a sum: month total = paid earlier + paid now.
  await signIn(page, "accountant");
  const receipts = (await history(request, "A")).payments;
  const last = receipts.find((p) => p.amount_minor === owedA + FULL)!;
  await page.goto(`/admin/fees/receipts/${last.id}`);
  const oldMonth = main(page).getByRole("region", { name: new RegExp((await live(request, "A", lastMonth)).challan_no) });
  for (const [label, value] of [["Month total after discount", rs(T - 66666 + R)], ["Paid earlier", rs(100000)], ["Paid now", rs(owedA)]] as const) {
    await expect(oldMonth.locator("dl > div").filter({ has: page.locator("dt", { hasText: label }) }).locator("dd"), label).toHaveText(value);
  }

  // The screens say the same as the API, on a phone and a desktop.
  await signIn(page, "principal");
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/admin/fees/reports/month?period=${lastMonth}`);
    const row = main(page).getByRole("link", { name: new RegExp(CLASS) });
    await expect(row).toContainText(rs(LAST));
    await expect(row).toContainText(rs(T - 66666 + R));
    await page.goto(`/admin/fees/reports/fee-list?class_id=${classId}`);
    await expect(main(page)).toContainText(NAMES.D);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `fee list at ${width}`).toBe(0);
  }
});

test("an empty month and an empty class say so", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(`/admin/fees/reports/month?period=${emptyMonth}`);
  await expect(main(page)).toContainText("No challans for");
  const report = await call(request, users.accountant, "GET", `/fees/reports/month?period=${emptyMonth}`);
  expect([report.sections, report.total.billed_minor]).toEqual([[], 0]);
  expect(csv(await call(request, users.accountant, "GET", `/fees/reports/month.csv?period=${emptyMonth}`))).toHaveLength(2);
  const nobody = (await call(request, users.admin, "POST", "/students/classes", { name: `Final Empty ${RUN}`, level_order: 3, branch_id: ((await call(request, users.admin, "GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id })).id;
  await page.goto(`/admin/fees/reports/fee-list?class_id=${nobody}`);
  await expect(main(page)).toContainText(/No students|Nobody|no one/i);
  await errorScreen(page);
  await page.goto(`/admin/fees/discounts?tab=pending&student=${students.E}`);
  await expect(main(page).getByRole("article")).toHaveCount(0);
  await errorScreen(page);
});

test("signed out while asking or approving: nothing is saved, sign-in is shown", async ({ page, request }) => {
  await signIn(page, "accountant");
  await openForm(page, "E");
  await page.getByLabel("Percent (1 to 100)").fill("15");
  await page.getByLabel("Reason", { exact: true }).fill("Expired");
  await page.context().clearCookies({ name: /^fss_(at|rt)$/ });
  await page.getByRole("button", { name: "Save discount" }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await listFor(request, "E")).toEqual([]);

  await call(request, users.accountant, "POST", "/fees/discounts", { student_id: students.E, fee_head_id: tuitionId, type: "percent", value: 15, first_period: thisMonth, last_period: thisMonth, reason: "Pending" });
  await signIn(page, "principal");
  await openApproval(page, "E", "Expired");
  await page.context().clearCookies({ name: /^fss_(at|rt)$/ });
  await confirm(page, "E").click();
  await expect(page).toHaveURL(/\/login/);
  expect((await listFor(request, "E"))[0]!.status).toBe("pending");
});

test("view-only user and teacher: what they see, typed URLs and the API", async ({ page, request }) => {
  test.setTimeout(180_000);
  const role = (await call(request, users.admin, "POST", "/roles", { key: `e2e_view_${RUN}`, name: `Fee viewer ${RUN}`, permissions: ["fees.view"] })).id as string;
  const teacherRole = ((await call(request, users.admin, "GET", "/roles")) as { id: string; key: string }[]).find((r) => r.key === "teacher")!.id;
  const viewer = await newUser(request, `e2e-viewer-${RUN}`, role);
  const teacher = await newUser(request, `e2e-teach21-${RUN}`, teacherRole);
  const pending = (await listFor(request, "E"))[0]!.id;
  const challan = (await live(request, "B", thisMonth)).id;
  const paymentId = (await history(request, "A")).payments[0]!.id;
  const ask = { student_id: students.E, fee_head_id: transportId, type: "percent", value: 1, first_period: thisMonth, last_period: thisMonth, reason: "no" };
  const writes: [string, string, unknown][] = [
    ["POST", "/fees/discounts", ask],
    ["POST", `/fees/discounts/${pending}/approve`, { reason: "no" }],
    ["POST", `/fees/discounts/${pending}/reject`, { reason: "no" }],
    ["POST", `/fees/discounts/${pending}/end`, { reason: "no" }],
    ["PUT", "/fees/discount-settings", { limit_pct: 100 }],
    ["POST", `/fees/challans/${challan}/void`, { reason: "no" }],
    ["POST", `/fees/payments/${paymentId}/reverse`, { reason: "no" }],
    ["POST", "/fees/challans/generate", { class_id: classId, period: emptyMonth, due_date: today }],
  ];
  const reads = ["/fees/discounts", "/fees/discount-settings", `/fees/reports/month?period=${thisMonth}`, `/fees/reports/collection?from=${today}&to=${today}`, `/fees/reports/fee-list?class_id=${classId}`, `/fees/reports/month.csv?period=${thisMonth}`, `/fees/reports/collection.csv?from=${today}&to=${today}`, `/fees/reports/fee-list.csv?class_id=${classId}`];
  for (const [method, path, body] of writes) {
    expect(await status(request, viewer, method, path, body), `viewer ${method} ${path}`).toBe(403);
    expect(await status(request, teacher, method, path, body), `teacher ${method} ${path}`).toBe(403);
  }
  for (const path of reads) {
    expect(await status(request, viewer, "GET", path), `viewer ${path}`).toBe(200);
    expect(await status(request, teacher, "GET", path), `teacher ${path}`).toBe(403);
    expect(await status(request, null, "GET", path), `anonymous ${path}`).toBe(401);
  }

  await signIn(page, `e2e-viewer-${RUN}`, S, USER_PW);
  await page.goto("/admin/fees/discounts");
  await expect(main(page)).toContainText(NAMES.E);
  await expect(page.getByLabel("Limit in percent")).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: /Approve|Reject|Withdraw|End discount/ })).toHaveCount(0);
  await page.goto(`/admin/fees/students/${students.E}`);
  await expect(page.getByRole("button", { name: "Ask for a discount" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Collect fee" })).toHaveCount(0);
  await page.goto(`/admin/fees/challans/${challan}`);
  await expect(page.getByRole("button", { name: "Void challan" })).toHaveCount(0);
  await page.goto(`/admin/fees/reports/fee-list?class_id=${classId}`);
  await expect(main(page)).toContainText(NAMES.B);
  for (const url of ["/admin/fees/generate", "/admin/fees/setup", `/admin/fees/collect?student=${students.E}`]) {
    await page.goto(url);
    await errorScreen(page);
    await expect(main(page).getByRole("button", { name: /^(Preview|Add|Save|Check payment|Create)/ }), url).toHaveCount(0);
  }

  await signIn(page, `e2e-teach21-${RUN}`, S, USER_PW);
  for (const url of ["/admin/fees/discounts", `/admin/fees/discounts?student=${students.E}`, "/admin/fees/reports", "/admin/fees/reports/month", `/admin/fees/reports/fee-list?class_id=${classId}`]) {
    await page.goto(url);
    await expect.poll(async () => /\/home$/.test(page.url()) || (await page.getByText("No access", { exact: true }).isVisible()), { message: url }).toBe(true);
    const text = await page.locator("body").innerText();
    for (const secret of [NAMES.E, "Rs "]) expect(text, url).not.toContain(secret);
  }
  const file = await page.request.get(`/admin/fees/reports/download/month?period=${thisMonth}`, { maxRedirects: 0 });
  expect([file.status(), await file.text()]).toEqual([303, ""]);
  expect((await listFor(request, "E"))[0]!.status).toBe("pending");
});

test("second branch and other school: discounts and reports stay apart", async ({ page, request }) => {
  const branches = (await call(request, users.admin, "GET", "/branches")) as { id: string; is_main: boolean }[];
  const junior = branches.find((b) => !b.is_main)!.id;
  const klass = (await call(request, users.admin, "POST", "/students/classes", { name: `Final Junior ${RUN}`, level_order: 1, branch_id: junior })).id as string;
  const section = (await call(request, users.admin, "POST", "/students/sections", { name: "A", class_id: klass })).id as string;
  const child = `Junior ${NAMES.A}`;
  const student = await addStudent(request, section, child, 1);
  await call(request, users.admin, "PUT", `/fees/structures/${klass}`, { items: [{ fee_head_id: tuitionId, amount_minor: T }] });
  const discount = (await call(request, users.admin, "POST", "/fees/discounts", { student_id: student, fee_head_id: tuitionId, type: "percent", value: 30, first_period: thisMonth, last_period: thisMonth, reason: "Junior only" })).id as string;
  await call(request, users.admin, "POST", "/fees/challans/generate", { class_id: klass, period: thisMonth, due_date: today });
  const receipt = (await (await pay(request, student, 1111)).json()).receipt_no as string;

  const theirs = await login(request, "admin", OTHER);
  const seen = async (token: string, school: string) => {
    const texts = [
      await call(request, token, "GET", "/fees/discounts?page=1", undefined, school),
      await call(request, token, "GET", `/fees/reports/month?period=${thisMonth}`, undefined, school),
      await call(request, token, "GET", `/fees/reports/month.csv?period=${thisMonth}`, undefined, school),
      await call(request, token, "GET", `/fees/reports/collection.csv?from=${today}&to=${today}`, undefined, school),
    ];
    return JSON.stringify(texts);
  };
  const branchSees = await seen(users.main, S);
  for (const hidden of [child, "Junior only", `Final Junior ${RUN}`, receipt]) expect(branchSees, `main campus sees ${hidden}`).not.toContain(hidden);
  expect(branchSees).toContain(CLASS);
  const schoolSees = await seen(theirs, OTHER);
  for (const hidden of [RUN, receipt]) expect(schoolSees, `al-noor sees ${hidden}`).not.toContain(hidden);
  for (const path of [`/fees/reports/fee-list?class_id=${klass}`, `/fees/reports/fee-list.csv?class_id=${klass}`]) expect(await status(request, users.main, "GET", path), path).toBe(404);
  expect(await status(request, theirs, "GET", `/fees/reports/fee-list?class_id=${classId}`, undefined, OTHER)).toBe(404);
  for (const action of ["approve", "reject", "end"]) {
    expect(await status(request, theirs, "POST", `/fees/discounts/${(await listFor(request, "E"))[0]!.id}/${action}`, { reason: "x" }, OTHER), action).toBe(404);
  }
  expect(await status(request, users.main, "POST", `/fees/discounts/${discount}/end`, { reason: "x" })).toBe(404);
  expect((await call(request, users.main, "GET", `/fees/discounts?student_id=${student}`)).items).toEqual([]);

  for (const [who, school] of [["accountant-main", S], ["admin", OTHER]] as const) {
    await signIn(page, who, school);
    await page.goto(`/admin/fees/discounts?tab=all&student=${student}`);
    await errorScreen(page);
    await expect(main(page)).not.toContainText("Junior only");
    await page.goto(`/admin/fees/students/${student}`);
    await expect(page.getByRole("heading", { name: "Page not found" }).or(main(page).getByText("This item no longer exists"))).toBeVisible();
    await page.goto(`/admin/fees/reports/fee-list?class_id=${klass}`);
    await errorScreen(page);
    await expect(main(page)).not.toContainText(child);
  }
});

test("module off: discount pages and API closed; on again: the same money", async ({ page, request }) => {
  const before = await history(request, "A");
  const pending = (await listFor(request, "E"))[0]!.id;
  await signIn(page, "admin");
  await platform!.set(false);
  try {
    for (const path of ["/fees/discounts", "/fees/discount-settings", `/fees/reports/month?period=${thisMonth}`]) expect(await status(request, users.admin, "GET", path), path).toBe(403);
    expect(await status(request, users.principal, "POST", `/fees/discounts/${pending}/approve`, { reason: "off" })).toBe(403);
    for (const url of ["/admin/fees/discounts", `/admin/fees/students/${students.A}`]) {
      await page.goto(url);
      await expect.poll(async () => /\/home$/.test(page.url()) || (await page.getByText("No access", { exact: true }).isVisible()), { message: url }).toBe(true);
      await expect(page.locator("body")).not.toContainText("Rs ");
    }
  } finally {
    await platform!.set(true);
  }
  expect(await history(request, "A")).toEqual(before);
});

test("no connection while voiding or reversing: the page stays, the reason is kept, nothing happens", async ({ page, context, request }) => {
  const challan = await live(request, "B", thisMonth);
  const payment = (await history(request, "A")).payments[0]!;
  await signIn(page, "principal");
  for (const [url, open, confirmName] of [
    [`/admin/fees/challans/${challan.id}`, "Void challan", "Confirm void"],
    [`/admin/fees/receipts/${payment.id}`, "Reverse payment", "Confirm reversal"],
  ] as const) {
    await page.goto(url);
    await page.getByRole("button", { name: open }).click();
    await page.getByLabel("Reason", { exact: true }).fill("Offline check");
    await context.setOffline(true);
    await page.getByRole("button", { name: confirmName }).click();
    await page.waitForTimeout(3000);
    const shown = (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 300);
    await expect.soft(page.getByLabel("Reason", { exact: true }), `${open} offline shows: ${shown}`).toHaveValue("Offline check", { timeout: 2000 });
    await context.setOffline(false);
  }
  expect((await live(request, "B", thisMonth)).status).toBe("unpaid");
  expect((await history(request, "A")).payments.filter((p) => p.reverses_payment_id)).toEqual([]);
});
