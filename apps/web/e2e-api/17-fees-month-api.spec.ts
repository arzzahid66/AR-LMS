import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { manyMatches } from "./many-matches";

// M4 fees QA: one fee month as a school lives it (two months issued, full, two parts, over-payment, reversal and
// paying again, void and regenerate, reprint, today's collection, history), two cashiers at once, a lost answer,
// roles, another school, a second branch, the module off and on, and total - allocations = balance everywhere.
// Money rows cannot be deleted, so everything is written in city-grammar; al-noor is only read.
// Serial: each step builds on the money of the one before.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const OTHER = "al-noor";
const RUN = Date.now().toString(36);
const CLASS = `Month ${RUN}`;
const TUITION = `Month Tuition ${RUN}`;
const TRANSPORT = `Month Transport ${RUN}`;
const EXAM = `Month Exam ${RUN}`;
const TEACHER = `e2e-qa17-${RUN}`;
const TEACHER_PW = "Teacher-fee-pass-77!";
const URDU = "احمد خان";
const PREV = 450051; // 333333 tuition + 66668 transport + 50050 exam
const CUR = 400001; // monthly heads only
const BOTH = PREV + CUR;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

type Challan = { id: string; challan_no: string; period: string; status: string; total_minor: number; paid_minor: number; balance_minor: number; student_id: string };
type Payment = { id: string; receipt_no: string; amount_minor: number; method: "cash" | "bank"; reverses_payment_id: string | null; reversed_by_payment_id: string | null };
type History = { name: string; balance_minor: number; earlier_unpaid_minor: number; challans: Challan[]; payments: Payment[] };
type Today = { date: string; cash_minor: number; bank_minor: number; total_minor: number; payment_count: number; reversal_count: number };
type Who = "full" | "parts" | "voided" | "race" | "drop";

const students = {} as Record<Who, { id: string; name: string }>;
const users = {} as Record<"admin" | "accountant" | "principal" | "main", string>;
let classId = "";
let sectionId = "";
let today = "";
let thisMonth = "";
let lastMonth = "";
let nextMonth = "";
let baseline: Today;
let firstReceiptOfParts = "";
let platform: { set: (enabled: boolean) => Promise<void>; was: boolean } | null = null;
let console_: APIRequestContext | null = null; // kept open: afterAll restores the module with it

const rs = (minor: number) => {
  const abs = Math.abs(minor);
  const paisa = abs % 100;
  return `${minor < 0 ? "-" : ""}Rs ${Math.trunc(abs / 100).toLocaleString("en-US")}${paisa ? `.${String(paisa).padStart(2, "0")}` : ""}`;
};
const shift = (month: string, by: number) => {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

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
const status = async (request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) =>
  (await send(request, token, method, path, data, school)).status();
const login = async (r: APIRequestContext, username: string, school = S, password = PW) =>
  (await call(r, null, "POST", "/auth/login", { username, password }, school)).access_token as string;
const history = async (r: APIRequestContext, who: Who): Promise<History> => call(r, users.admin, "GET", `/fees/students/${students[who].id}`);
const todayOf = async (r: APIRequestContext, token = users.admin): Promise<Today> => call(r, token, "GET", "/fees/collections/today");
const pay = (r: APIRequestContext, token: string, student: string, amount_minor: number, extra: Record<string, unknown> = {}) =>
  send(r, token, "POST", "/fees/payments", { student_id: student, amount_minor, method: "cash", idempotency_key: crypto.randomUUID(), ...extra });
const reverse = (r: APIRequestContext, payment: string) => call(r, users.principal, "POST", `/fees/payments/${payment}/reverse`, { reason: "QA month check" });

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

async function addStudent(r: APIRequestContext, section: string, name: string, roll_no: number) {
  const [first_name, ...rest] = name.split(" ");
  const guardians = [{ first_name: "Guardian", relation: "father" }];
  return (await call(r, users.admin, "POST", "/students", { first_name, last_name: rest.join(" "), section_id: section, roll_no, guardians })).id as string;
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

  // A real al-noor student (read only): the same name is admitted here, to prove the two stay apart.
  const theirs = await login(r, "admin", OTHER);
  const real = ((await call(r, theirs, "GET", "/fees/challans?page_size=1", undefined, OTHER)).items as { student_name: string }[])[0]!;

  const branch = ((await call(r, users.admin, "GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;
  classId = (await call(r, users.admin, "POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch })).id;
  sectionId = (await call(r, users.admin, "POST", "/students/sections", { name: "A", class_id: classId })).id;
  const names: Record<Who, string> = { full: real.student_name, parts: URDU, voided: `Dua ${RUN}`, race: `Ehsan ${RUN}`, drop: `Farah ${RUN}` };
  for (const [i, who] of (Object.keys(names) as Who[]).entries()) students[who] = { name: names[who], id: await addStudent(r, sectionId, names[who], i + 1) };

  const heads: { fee_head_id: string; amount_minor: number }[] = [];
  for (const [name, frequency, amount] of [[TUITION, "monthly", 333333], [TRANSPORT, "monthly", 66668], [EXAM, "annual", 50050]] as const) {
    const head = await call(r, users.admin, "POST", "/fees/heads", { name, frequency });
    heads.push({ fee_head_id: head.id, amount_minor: amount });
  }
  await call(r, users.admin, "PUT", `/fees/structures/${classId}`, { items: heads });
  baseline = await todayOf(r);
  today = baseline.date;
  thisMonth = today.slice(0, 7);
  lastMonth = shift(thisMonth, -1);
  nextMonth = shift(thisMonth, 1);
  await r.dispose();
});

test.afterAll(async () => {
  // Whatever happened, the module goes back to how it was found.
  if (platform) await platform.set(platform.was);
  await console_?.dispose();
});

async function signIn(page: Page, username: string, school = S, password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(home|parent)$/);
}
const main = (page: Page) => page.locator("main");
const receipt = (page: Page) => page.getByRole("article", { name: "Fee receipt" });
const saveButton = (page: Page) => page.getByRole("button", { name: /^Save payment of/ });
const collectUrl = (who: Who) => `/admin/fees/collect?student=${students[who].id}`;
const historyUrl = (who: Who) => `/admin/fees/students/${students[who].id}`;
/** One "label value" line, matched exactly so Rs 1,000 does not pass for Rs 1,000.50. */
async function line(page: Page, label: string | RegExp, value: string) {
  const row = main(page).locator("dl > div").filter({ has: page.locator("dt", { hasText: label }) }).first();
  await expect(row.locator("dd")).toHaveText(value);
}
async function check(page: Page, amount: string) {
  await page.getByLabel("Amount received (Rs)").fill(amount);
  await page.getByRole("button", { name: "Check payment" }).click();
}
async function saveAndReceipt(page: Page) {
  await saveButton(page).click();
  await expect(page).toHaveURL(/\/admin\/fees\/receipts\//);
  return new URL(page.url()).pathname.split("/").pop()!;
}
async function generateOnScreen(page: Page, month: string, extra: string | null) {
  await page.goto("/admin/fees/generate");
  await page.getByRole("combobox", { name: /^Class/ }).selectOption({ label: CLASS });
  await page.getByRole("textbox", { name: "Month", exact: true }).fill(month);
  await page.getByLabel("Due date").fill(today);
  if (extra) await page.getByLabel(extra).check();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("heading", { name: "Check before creating" })).toBeVisible();
}

test("empty lists, then two months issued with preview totals to the paisa", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(historyUrl("full"));
  await expect(main(page)).toContainText("No challans for this student yet.");
  await expect(main(page)).toContainText("No payments yet.");
  await line(page, "Total balance", "Rs 0");
  await page.goto(`/admin/fees/collect?q=nobody-${RUN}`);
  await expect(main(page)).toContainText(/No students? /i);

  for (const [month, extra, each] of [[lastMonth, EXAM, PREV], [thisMonth, null, CUR]] as const) {
    await generateOnScreen(page, month, extra);
    await line(page, "Each challan", rs(each));
    await line(page, "New challans", "5");
    await line(page, "Already have one", "0");
    await line(page, "Total", rs(5 * each));
    await page.getByRole("button", { name: "Create challans: 5" }).click();
    await expect(page.getByRole("status")).toContainText(`Challans created: 5. Total ${rs(5 * each)}.`);
  }
  const list = await call(request, users.admin, "GET", `/fees/challans?class_id=${classId}`);
  expect([list.total, list.total_minor, list.paid_minor, list.balance_minor]).toEqual([10, 5 * BOTH, 0, 5 * BOTH]);
  await page.goto(`/admin/fees?class_id=${classId}`);
  await expect(main(page)).toContainText(`10 challans · Total ${rs(5 * BOTH)} · Paid Rs 0 · Balance ${rs(5 * BOTH)}`);
});

test("full payment of two months: arrears shown first, both cleared by one receipt", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(historyUrl("full"));
  await line(page, "Total balance", rs(BOTH));
  await line(page, "Of which, earlier months unpaid", rs(PREV));
  await page.goto(collectUrl("full"));
  await line(page, "Total balance", rs(BOTH));
  await page.getByRole("button", { name: "Full", exact: true }).click();
  await expect(page.getByLabel("Amount received (Rs)")).toHaveValue("8500.52");
  await page.getByRole("button", { name: "Check payment" }).click();
  await line(page, "Will remain", "Rs 0");
  await saveAndReceipt(page);
  await line(page, "Amount paid", rs(BOTH));
  await line(page, "Still owed", "Rs 0");
  await expect(receipt(page)).toContainText(students.full.name);
  await expect(receipt(page)).toContainText(rs(PREV));
  await expect(receipt(page)).toContainText(rs(CUR));

  const h = await history(request, "full");
  expect(h.challans.map((c) => [c.status, c.balance_minor])).toEqual([["paid", 0], ["paid", 0]]);
  expect(h.payments).toHaveLength(1);
  await page.goto(collectUrl("full"));
  await expect(main(page)).toContainText("Nothing is due for this student.");
  await expect(page.getByLabel("Amount received (Rs)")).toHaveCount(0);
});

test("two parts, cash then bank: oldest month first, same figures on receipt, history and challan", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(collectUrl("parts"));
  await expect(main(page)).toContainText(URDU);
  await check(page, "4,600.51");
  await line(page, "Will remain", rs(BOTH - 460051));
  firstReceiptOfParts = await saveAndReceipt(page);
  await line(page, "Amount paid", "Rs 4,600.51");
  await line(page, "Still owed", "Rs 3,900.01");
  await expect(receipt(page)).toContainText("Rs 4,500.51");
  await expect(receipt(page)).toContainText("Rs 100");

  let h = await history(request, "parts");
  const current = h.challans.find((c) => c.period === thisMonth)!;
  expect([h.balance_minor, h.earlier_unpaid_minor, current.paid_minor, current.balance_minor, current.status]).toEqual([390001, 0, 10000, 390001, "partial"]);
  await page.goto(historyUrl("parts"));
  await line(page, "Total balance", "Rs 3,900.01");
  await line(page, "Of which, earlier months unpaid", "Rs 0");
  await page.goto(`/admin/fees/challans/${current.id}`);
  await line(page, /This month's total/, "Rs 4,000.01");
  await line(page, "Paid (from payments)", "Rs 100");
  await line(page, /^Balance$/, "Rs 3,900.01");

  await page.goto(collectUrl("parts"));
  await check(page, "3900.01");
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Paid by").selectOption("bank");
  await page.getByLabel("Reference").fill(`QA17-${RUN}`);
  await page.getByRole("button", { name: "Check payment" }).click();
  await saveAndReceipt(page);
  await line(page, "Amount paid", "Rs 3,900.01");
  await line(page, "Still owed", "Rs 0");
  h = await history(request, "parts");
  expect([h.balance_minor, h.payments.length, sum(h.payments.map((p) => p.amount_minor))]).toEqual([0, 2, BOTH]);
});

test("one paisa too much and other wrong amounts write nothing", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(collectUrl("voided"));
  for (const [typed, message] of [
    ["8500.53", "The amount is more than the balance. Nothing was saved."],
    ["0", "The amount must be more than zero."],
    ["100.505", "Use at most 2 digits after the point (paisa)."],
    ["", "Enter the amount."],
  ] as const) {
    await check(page, typed);
    await expect(main(page)).toContainText(message);
    await expect(saveButton(page)).toHaveCount(0);
  }
  const id = students.voided.id;
  expect((await pay(request, users.accountant, id, BOTH + 1)).status()).toBe(409);
  for (const amount of [0, -1, 100.5, "100"]) expect((await pay(request, users.accountant, id, amount as number)).status(), String(amount)).toBe(422);
  expect((await pay(request, users.accountant, id, 100, { method: "bank" })).status()).toBe(422);
  expect((await history(request, "voided")).payments).toHaveLength(0);
});

test("reversal (double tap) restores the balance, then the same money is collected again", async ({ page, request }) => {
  const before = await history(request, "parts");
  const bank = before.payments.find((p) => p.method === "bank")!;
  await signIn(page, "principal");
  await page.goto(`/admin/fees/receipts/${bank.id}`);
  await page.getByRole("button", { name: "Reverse payment" }).click();
  await page.getByRole("button", { name: "Confirm reversal" }).click(); // no reason: nothing happens
  expect((await history(request, "parts")).payments).toHaveLength(2);
  await page.getByLabel("Reason").fill("Cheque bounced");
  await page.getByRole("button", { name: "Confirm reversal" }).dblclick();
  await expect(receipt(page)).toContainText("Reversal entry");
  await line(page, "Amount reversed", "-Rs 3,900.01");
  await line(page, "Still owed", "Rs 3,900.01");
  let h = await history(request, "parts");
  expect([h.balance_minor, h.payments.length, h.payments.filter((p) => p.reverses_payment_id === bank.id).length]).toEqual([390001, 3, 1]);
  await page.goto(`/admin/fees/receipts/${bank.id}`);
  await expect(receipt(page).getByRole("alert")).toContainText("REVERSED");

  await signIn(page, "accountant");
  await page.goto(collectUrl("parts"));
  await check(page, "3900.01");
  const again = await saveAndReceipt(page);
  expect(again).not.toBe(bank.id);
  await line(page, "Still owed", "Rs 0");
  h = await history(request, "parts");
  expect([h.balance_minor, h.payments.length, sum(h.payments.map((p) => p.amount_minor))]).toEqual([0, 4, BOTH]);
  expect(new Set(h.payments.map((p) => p.receipt_no)).size).toBe(4);
  await page.goto(historyUrl("parts"));
  await expect(main(page).getByRole("link", { name: /RCP-/ })).toHaveCount(4); // the original, its reversal and both others stay visible
  await expect(main(page).getByText(/^Reversed by RCP-/)).toHaveCount(1);
  await expect(main(page)).toContainText("Reason: Cheque bounced");
});

test("receipt reprint: same number and amount, one A4 page, nothing new recorded", async ({ page, request }) => {
  const h = await history(request, "parts");
  const first = h.payments.find((p) => p.id === firstReceiptOfParts)!;
  await signIn(page, "accountant");
  for (let i = 0; i < 2; i++) {
    await page.goto(`/admin/fees/receipts/${first.id}`);
    await line(page, "Receipt no.", first.receipt_no);
    await line(page, "Amount paid", "Rs 4,600.51");
    await line(page, "Still owed", "Rs 0"); // balances on a receipt are as of the day it is viewed
  }
  await expect(page.getByRole("button", { name: "Print receipt" })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: "Print receipt" })).toBeHidden();
  await expect(receipt(page)).toBeVisible();
  const pdf = (await page.pdf({ format: "A4" })).toString("latin1");
  expect(pdf.match(/\/Type\s*\/Page(?!s)/g)?.length).toBe(1);
  expect((await history(request, "parts")).payments).toHaveLength(4);
});

test("today's collection by method, with the reversal, matches the payments and the screen", async ({ page, request }) => {
  const rows = [...(await history(request, "full")).payments, ...(await history(request, "parts")).payments];
  const by = (method: string) => sum(rows.filter((p) => p.method === method).map((p) => p.amount_minor));
  expect([by("cash"), by("bank")]).toEqual([BOTH + 460051 + 390001, 0]); // bank: 390001 taken and reversed
  const now = await todayOf(request);
  expect(now.cash_minor - baseline.cash_minor).toBe(by("cash"));
  expect(now.bank_minor - baseline.bank_minor).toBe(by("bank"));
  expect(now.total_minor - baseline.total_minor).toBe(by("cash") + by("bank"));
  expect(now.total_minor).toBe(now.cash_minor + now.bank_minor);
  expect([now.payment_count - baseline.payment_count, now.reversal_count - baseline.reversal_count]).toEqual([4, 1]);

  await signIn(page, "accountant");
  await page.goto("/admin/fees");
  const box = page.getByTestId("today");
  for (const [label, minor] of [["Cash", now.cash_minor], ["Bank", now.bank_minor], ["Total", now.total_minor]] as const) {
    await expect(box.locator("div").filter({ has: page.locator("dt", { hasText: label }) }).locator("dd")).toHaveText(rs(minor));
  }
  await expect(main(page)).toContainText(`Payments: ${now.payment_count} · Reversals: ${now.reversal_count}`);
  const list = await call(request, users.admin, "GET", `/fees/challans?class_id=${classId}`);
  expect([list.paid_minor, list.balance_minor]).toEqual([2 * BOTH, 3 * BOTH]);
});

test("void an unpaid challan, then generating again makes only that one", async ({ page, request }) => {
  const old = (await history(request, "voided")).challans.find((c) => c.period === thisMonth)!;
  expect(await status(request, users.accountant, "POST", `/fees/challans/${old.id}/void`, { reason: "no" })).toBe(403);
  const paid = (await history(request, "full")).challans[0]!;
  expect(await status(request, users.principal, "POST", `/fees/challans/${paid.id}/void`, { reason: "paid one" })).toBe(409);

  await signIn(page, "accountant");
  await page.goto(`/admin/fees/challans/${old.id}`);
  await expect(main(page).getByText(old.challan_no).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Void challan" })).toHaveCount(0);

  await signIn(page, "principal");
  await page.goto(`/admin/fees/challans/${old.id}`);
  await page.getByRole("button", { name: "Void challan" }).click();
  await page.getByLabel("Reason").fill("Wrong month slip");
  await page.getByRole("button", { name: "Confirm void" }).dblclick();
  await expect(main(page)).toContainText("This challan was voided. Reason: Wrong month slip");
  await line(page, /^Balance$/, "Rs 0");
  expect((await history(request, "voided")).balance_minor).toBe(PREV);

  await signIn(page, "accountant");
  await generateOnScreen(page, thisMonth, null);
  await line(page, "New challans", "1");
  await line(page, "Already have one", "4");
  await line(page, "Total", rs(CUR));
  await page.getByRole("button", { name: "Create challans: 1" }).click();
  await expect(page.getByRole("status")).toContainText(`Challans created: 1. Total ${rs(CUR)}.`);
  const h = await history(request, "voided");
  const months = h.challans.filter((c) => c.period === thisMonth);
  expect(months.map((c) => c.status).sort()).toEqual(["unpaid", "void"]);
  expect(months.find((c) => c.status === "unpaid")!.challan_no).not.toBe(old.challan_no);
  expect(h.balance_minor).toBe(BOTH);
});

test("changing the class fees after issue leaves issued challans alone", async ({ page, request }) => {
  const issued = async () => {
    const items = (await call(request, users.admin, "GET", `/fees/challans?class_id=${classId}`)).items as Challan[];
    return Promise.all(items.map((c) => call(request, users.admin, "GET", `/fees/challans/${c.id}`)));
  };
  const before = await issued();
  const heads = (await call(request, users.admin, "GET", "/fees/heads")) as { id: string; name: string }[];
  const id = (name: string) => heads.find((h) => h.name === name)!.id;
  await call(request, users.admin, "PATCH", `/fees/heads/${id(TUITION)}`, { name: `${TUITION} new` });
  await call(request, users.admin, "PUT", `/fees/structures/${classId}`, {
    items: [{ fee_head_id: id(TUITION), amount_minor: 500000 }, { fee_head_id: id(TRANSPORT), amount_minor: 66668 }],
  });
  expect(await issued()).toEqual(before);

  await signIn(page, "accountant");
  const old = (await history(request, "race")).challans.find((c) => c.period === thisMonth)!;
  await page.goto(`/admin/fees/challans/${old.id}`);
  await line(page, /This month's total/, rs(CUR));
  await line(page, TUITION, "Rs 3,333.33");
  await expect(main(page)).not.toContainText(`${TUITION} new`);
  await generateOnScreen(page, nextMonth, null); // preview only
  await line(page, "Each challan", "Rs 5,666.68");
  await line(page, `${TUITION} new`, "Rs 5,000");
  expect((await history(request, "race")).balance_minor).toBe(BOTH);
});

test("two cashiers collect the same balance at once: one payment", async ({ browser, baseURL, request }) => {
  const open = async (b: Browser, who: string) => {
    const page = await (await b.newContext({ baseURL, viewport: { width: 360, height: 800 } })).newPage();
    await signIn(page, who);
    await page.goto(collectUrl("race"));
    await page.getByRole("button", { name: "Full", exact: true }).click();
    await page.getByRole("button", { name: "Check payment" }).click();
    await expect(saveButton(page)).toBeVisible();
    return page;
  };
  const pages = [await open(browser, "accountant"), await open(browser, "admin")];
  await Promise.all(pages.map((p) => saveButton(p).click()));
  const won = () => pages.filter((p) => p.url().includes("/receipts/"));
  await expect.poll(() => won().length).toBe(1);
  const lost = pages.find((p) => !won().includes(p))!;
  // The page refreshes to a zero balance; the refused cashier still reads why, and whose receipt took the money.
  await expect(main(lost)).toContainText("Nothing is due for this student.");
  const [taken] = (await history(request, "race")).payments;
  const notice = main(lost).getByRole("alert");
  await expect(notice).toContainText("Nothing was saved. Another payment was recorded for this student first");
  await expect(notice.getByRole("link")).toHaveText(new RegExp(`^${taken!.receipt_no}: Rs\\s8,500\\.52, received by (accountant|admin)$`));
  await expect(main(lost).getByRole("heading", { name: "Paid today" })).toBeVisible();
  await expect(saveButton(lost)).toHaveCount(0);
  expect(won()).toHaveLength(1);
  let h = await history(request, "race");
  expect([h.balance_minor, h.payments.length]).toEqual([0, 1]);
  for (const p of pages) await p.context().close();
  await reverse(request, h.payments[0]!.id);

  const id = students.race.id;
  const tokens = [users.accountant, users.admin, users.accountant, users.admin, users.accountant, users.admin];
  const full = await Promise.all(tokens.map((t) => pay(request, t, id, BOTH)));
  expect(full.map((r) => r.status()).sort()).toEqual([201, 409, 409, 409, 409, 409]);
  await reverse(request, (await full.find((r) => r.status() === 201)!.json()).id);

  const over = await Promise.all([pay(request, users.accountant, id, 500000), pay(request, users.admin, id, 500000)]);
  expect(over.map((r) => r.status()).sort()).toEqual([201, 409]);
  const fit = await Promise.all([pay(request, users.accountant, id, 100001), pay(request, users.admin, id, 100001)]);
  expect(fit.map((r) => r.status())).toEqual([201, 201]);
  h = await history(request, "race");
  expect(h.balance_minor).toBe(BOTH - 700002);
  for (const c of h.challans) expect(c.paid_minor).toBeGreaterThanOrEqual(0);
  expect(sum(h.challans.map((c) => c.paid_minor))).toBe(700002);
});

const pendingPanel = (page: Page) => page.getByRole("region", { name: "A payment has no answer yet" });
const checkPayment = (page: Page) => page.getByRole("button", { name: "Check or save this payment" });
const amountBox = (page: Page) => page.getByLabel("Amount received (Rs)");
/** Press Save and lose the answer; the server has saved it when `reaches` is true. */
async function saveWithoutAnswer(page: Page, amount: string, reaches = true) {
  await check(page, amount);
  let drop = true;
  await page.route("**/*", async (route) => {
    if (route.request().method() !== "POST" || !drop) return route.fallback();
    drop = false;
    if (reaches) await route.fetch();
    return route.abort("connectionreset");
  });
  await saveButton(page).click();
  await expect(main(page).getByRole("alert")).toContainText("we do not know if it was saved");
  await expect(pendingPanel(page)).toBeVisible();
  await page.unrouteAll();
}
const paid = async (r: APIRequestContext, amount: number) => (await history(r, "drop")).payments.filter((p) => p.amount_minor === amount).length;

test("lost answer: the attempt survives a reload, and checking it records nothing twice", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(collectUrl("drop"));
  await saveWithoutAnswer(page, "1000");
  await expect(amountBox(page)).toHaveCount(0); // no second amount while this one has no answer

  await page.reload();
  await expect(pendingPanel(page)).toContainText("Rs 1,000");
  await expect(amountBox(page)).toHaveCount(0);
  await expect(main(page).getByRole("heading", { name: "Paid today" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  const stored = await page.evaluate(() => Object.values({ ...sessionStorage }).join(" "));
  expect(stored).toContain('"amount_minor":100000');
  expect(stored).not.toContain(students.drop.name);
  await expect(pendingPanel(page)).toContainText(/Tried on \d{1,2} \w+ \d{4}, \d{2}:\d{2}/);

  // Another lost answer while checking keeps it.
  await page.route("**/*", (route) => (route.request().method() === "POST" ? route.abort("connectionreset") : route.fallback()));
  await checkPayment(page).click();
  await expect(main(page).getByRole("alert")).toContainText("we do not know if it was saved");
  await page.unrouteAll();

  await checkPayment(page).click();
  await expect(page).toHaveURL(/\/receipts\/.*\?repeat=1/);
  await expect(page.getByText("No new money was recorded now.")).toBeVisible();
  expect((await history(request, "drop")).payments.map((p) => p.amount_minor)).toEqual([100000]);
  await page.goto(collectUrl("drop"));
  await expect(pendingPanel(page)).toHaveCount(0);
  await expect(amountBox(page)).toBeVisible();
  await expect(main(page)).toContainText((await history(request, "drop")).payments[0]!.receipt_no);
});

test("lost before the server: checking saves it once; refused if the money was taken meanwhile", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(collectUrl("drop"));
  await saveWithoutAnswer(page, "500", false);
  expect(await paid(request, 50000)).toBe(0);
  await page.reload();
  await checkPayment(page).click();
  await expect(page).toHaveURL(/\/receipts\//);
  await expect(page.getByText("No new money was recorded now.")).toHaveCount(0);
  expect(await paid(request, 50000)).toBe(1);

  await page.goto(collectUrl("drop"));
  await saveWithoutAnswer(page, "700", false);
  const rest = (await history(request, "drop")).balance_minor;
  const other = await (await pay(request, users.admin, students.drop.id, rest)).json();
  await checkPayment(page).click();
  await expect(main(page).getByRole("alert")).toContainText("Nothing was saved. The amount is more than what is due now.");
  await expect(pendingPanel(page)).toHaveCount(0);
  await expect(main(page)).toContainText("Nothing is due for this student.");
  expect(await paid(request, 70000)).toBe(0);
  await reverse(request, other.id);
});

test("never arrived, same cash taken in a second tab: the first forgets the attempt, one payment", async ({ page, context, request }) => {
  await signIn(page, "accountant");
  await page.goto(collectUrl("drop"));
  await saveWithoutAnswer(page, "321", false);

  const second = await context.newPage(); // its own sessionStorage: nothing is pending there
  await second.goto(collectUrl("drop"));
  await check(second, "321");
  await saveAndReceipt(second);
  const receiptNo = (await history(request, "drop")).payments.find((p) => p.amount_minor === 32100)!.receipt_no;
  await second.close();

  await page.reload();
  await expect(main(page).getByRole("link", { name: new RegExp(receiptNo) })).toBeVisible(); // "Paid today"
  const forget = page.getByRole("button", { name: "Already collected another way, forget it" });
  page.once("dialog", (d) => d.dismiss());
  await forget.click();
  await expect(pendingPanel(page)).toBeVisible();
  let posts = 0;
  page.once("dialog", (d) => {
    page.on("request", (r) => void (r.method() === "POST" && posts++));
    void d.accept();
  });
  await forget.click();
  await expect(pendingPanel(page)).toHaveCount(0);
  await expect(amountBox(page)).toHaveValue("");
  await page.reload();
  await expect(amountBox(page)).toBeVisible();
  await expect(pendingPanel(page)).toHaveCount(0);
  expect(posts).toBe(0);
  expect(await paid(request, 32100)).toBe(1);
});

test("an attempt stored without a time is still offered", async ({ page }) => {
  await signIn(page, "accountant");
  await page.goto(collectUrl("drop"));
  await saveWithoutAnswer(page, "111", false);
  await page.evaluate(() => {
    for (const key of Object.keys(sessionStorage)) {
      const value = JSON.parse(sessionStorage.getItem(key)!);
      delete value.made_at;
      sessionStorage.setItem(key, JSON.stringify(value));
    }
  });
  await page.reload();
  await expect(pendingPanel(page)).toContainText("The time of this try was not recorded.");
  await expect(checkPayment(page)).toBeEnabled();
});

test("session lost: only the same user can check the attempt, and signing out forgets it", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto(collectUrl("drop"));
  await check(page, "100");
  await page.context().clearCookies();
  await saveButton(page).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await paid(request, 10000)).toBe(0);

  await signIn(page, "admin"); // same school, another user
  await page.goto(collectUrl("drop"));
  await expect(amountBox(page)).toBeVisible();
  await expect(pendingPanel(page)).toHaveCount(0);

  await signIn(page, "accountant");
  await page.goto(collectUrl("drop"));
  await expect(pendingPanel(page)).toContainText("Rs 100");
  await expect(checkPayment(page)).toBeEnabled();
  // Someone else signs in from another tab: this tab's check is not sent in their name.
  const second = await page.context().newPage();
  await signIn(second, "admin");
  await second.close();
  await checkPayment(page).click();
  await expect(main(page)).not.toContainText("A payment has no answer yet");
  expect(await paid(request, 10000)).toBe(0);

  await signIn(page, "accountant");
  await page.goto(collectUrl("drop"));
  await expect(pendingPanel(page)).toBeVisible(); // still kept
  const asked: string[] = [];
  page.once("dialog", (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toContain("Signing out forgets it");
  await page.reload();
  await expect(pendingPanel(page)).toBeVisible(); // stayed signed in, nothing dropped
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await signIn(page, "accountant");
  await page.goto(collectUrl("drop"));
  await expect(amountBox(page)).toBeVisible();
  await expect(pendingPanel(page)).toHaveCount(0);
  expect(await paid(request, 10000)).toBe(0);
  // Nothing unanswered: no question.
  page.on("dialog", (d) => {
    asked.push(d.message());
    void d.accept();
  });
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(asked).toHaveLength(1);
});

test("search says when there are more than 20 matches", async ({ page, request }) => {
  const q = await manyMatches((method, path, data) => call(request, users.admin, method, path, data));
  const rows = (await call(request, users.accountant, "GET", `/fees/students?q=${q}`)) as { more_matches: boolean }[];
  expect(rows[0]!.more_matches).toBe(true);
  await signIn(page, "accountant");
  await page.goto(`/admin/fees/collect?q=${q}`);
  await expect(main(page).getByRole("status")).toHaveText("More than 20 matches, type more.");
  await page.goto(`/admin/fees/collect?q=${encodeURIComponent(students.drop.name)}`);
  await expect(main(page).getByRole("link", { name: new RegExp(students.drop.name) })).toHaveCount(1);
  await expect(main(page).getByRole("status")).toHaveCount(0);
});

test("accountant, principal, teacher and parent: buttons, typed URLs and API", async ({ page, request }) => {
  test.setTimeout(180_000);
  const h = await history(request, "parts");
  const live = h.payments.find((p) => !p.reverses_payment_id && !p.reversed_by_payment_id)!;
  const unpaid = (await history(request, "voided")).challans.find((c) => c.status === "unpaid")!;

  await signIn(page, "accountant");
  await page.goto(`/admin/fees/receipts/${live.id}`);
  await expect(receipt(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Reverse payment" })).toHaveCount(0);
  expect(await status(request, users.accountant, "POST", `/fees/payments/${live.id}/reverse`, { reason: "no" })).toBe(403);
  await signIn(page, "principal");
  await page.goto(`/admin/fees/receipts/${live.id}`);
  await expect(page.getByRole("button", { name: "Reverse payment" })).toBeVisible();
  for (const bad of [`/admin/fees/receipts/${crypto.randomUUID()}`, "/admin/fees/challans/abc", `/admin/fees/students/${crypto.randomUUID()}`]) {
    await page.goto(bad);
    await expect(page.getByRole("heading", { name: "Page not found" }), bad).toBeVisible();
  }

  const role = ((await call(request, users.admin, "GET", "/roles")) as { id: string; key: string }[]).find((r) => r.key === "teacher")!.id;
  const user = await call(request, users.admin, "POST", "/users", { username: TEACHER, temporary_password: "Temp-fee-pass-12345" });
  await call(request, users.admin, "POST", `/users/${user.id}/roles`, { role_id: role, branch_id: null });
  const first = await login(request, TEACHER, S, "Temp-fee-pass-12345");
  await call(request, first, "POST", "/auth/change-password", { current_password: "Temp-fee-pass-12345", new_password: TEACHER_PW });
  const teacher = await login(request, TEACHER, S, TEACHER_PW);
  const parent = await login(request, "parent");

  const reads = ["/fees", "/fees/heads", "/fees/structures", "/fees/challans", `/fees/challans/${unpaid.id}`, `/fees/payments/${live.id}`, "/fees/students?q=a", `/fees/students/${students.parts.id}`, "/fees/defaulters", "/fees/collections/today"];
  for (const [who, token] of [["teacher", teacher], ["parent", parent]] as const) {
    for (const path of reads) expect(await status(request, token, "GET", path), `${who} ${path}`).toBe(403);
    expect((await pay(request, token, students.voided.id, 100)).status(), who).toBe(403);
    expect(await status(request, token, "POST", "/fees/challans/generate", { class_id: classId, period: thisMonth, due_date: today }), who).toBe(403);
    expect(await status(request, token, "POST", `/fees/payments/${live.id}/reverse`, { reason: "no" }), who).toBe(403);
    expect(await status(request, token, "POST", `/fees/challans/${unpaid.id}/void`, { reason: "no" }), who).toBe(403);
  }
  for (const path of reads) expect(await status(request, null, "GET", path), `anonymous ${path}`).toBe(401);

  const urls = ["/admin/fees", "/admin/fees/setup", "/admin/fees/generate", "/admin/fees/defaulters", collectUrl("voided"), historyUrl("parts"), `/admin/fees/receipts/${live.id}`, `/admin/fees/challans/${unpaid.id}`];
  for (const [who, password] of [[TEACHER, TEACHER_PW], ["parent", PW]] as const) {
    await signIn(page, who, S, password);
    // a parent has their own "Fees" tab (parent views): neither gets a way into the office screens
    await expect(page.locator('a[href^="/admin/fees"]')).toHaveCount(0);
    for (const url of urls) {
      await page.goto(url);
      await expect.poll(async () => /\/(home|parent)$/.test(page.url()) || (await page.getByText("No access", { exact: true }).isVisible()), { message: `${who} ${url}` }).toBe(true);
      const text = await page.locator("body").innerText();
      for (const secret of [URDU, students.voided.name, "RCP-", "CH-0", "Rs "]) expect(text, `${who} ${url} shows ${secret}`).not.toContain(secret);
    }
  }
  expect((await history(request, "voided")).balance_minor).toBe(BOTH);
});

test("the other school sees none of it, with the same student name on file", async ({ page, request }) => {
  const theirs = await login(request, "admin", OTHER);
  const mine = await history(request, "full");
  const challan = mine.challans[0]!.id;
  const payment = mine.payments[0]!.id;
  const q = encodeURIComponent(students.full.name);
  const found = async (token: string, school: string, text = q) => ((await call(request, token, "GET", `/fees/students?q=${text}`, undefined, school)) as { student_id: string }[]).map((s) => s.student_id);
  const here = await found(users.accountant, S);
  const there = await found(theirs, OTHER);
  // Every run adds another student of this name, and search returns 20 at most: find ours by admission number.
  const { admission_no } = (await call(request, users.admin, "GET", `/fees/students/${students.full.id}`)) as { admission_no: string };
  expect(here.length).toBeGreaterThan(0);
  expect(await found(users.accountant, S, admission_no)).toEqual([students.full.id]);
  expect(there.length).toBeGreaterThan(0);
  expect(there.filter((id) => here.includes(id) || id === students.full.id)).toEqual([]);

  for (const path of [`/fees/challans/${challan}`, `/fees/payments/${payment}`, `/fees/students/${students.full.id}`]) {
    expect(await status(request, theirs, "GET", path, undefined, OTHER), path).toBe(404);
  }
  expect((await call(request, theirs, "GET", `/fees/challans?class_id=${classId}`, undefined, OTHER)).total).toBe(0);
  expect(await status(request, theirs, "POST", "/fees/payments", { student_id: students.voided.id, amount_minor: 100, method: "cash", idempotency_key: crypto.randomUUID() }, OTHER)).toBe(404);
  expect(await status(request, theirs, "POST", `/fees/payments/${payment}/reverse`, { reason: "other school" }, OTHER)).toBe(404);
  expect(await status(request, theirs, "POST", `/fees/challans/${challan}/void`, { reason: "other school" }, OTHER)).toBe(404);
  expect(await status(request, theirs, "POST", "/fees/challans/preview", { class_id: classId, period: thisMonth, due_date: today }, OTHER)).toBe(404);
  expect(await status(request, users.admin, "GET", "/fees/challans", undefined, OTHER), "city token on al-noor").toBe(401);

  await signIn(page, "admin", OTHER);
  for (const url of [historyUrl("full"), `/admin/fees/receipts/${payment}`, `/admin/fees/challans/${challan}`, collectUrl("full")]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { name: "Page not found" }).or(main(page).getByText("This item no longer exists")), url).toBeVisible();
  }
  await page.goto(`/admin/fees/collect?q=${q}`);
  const links = main(page).getByRole("link", { name: new RegExp(students.full.name) });
  await expect(links).toHaveCount(there.length);
  const hrefs = await links.evaluateAll((list) => list.map((x) => x.getAttribute("href")!));
  for (const href of hrefs) expect(href).not.toContain(students.full.id);
  expect((await history(request, "full")).payments).toHaveLength(1);
});

test("second branch: the main campus accountant cannot see or touch the junior section", async ({ page, request }) => {
  const branches = (await call(request, users.admin, "GET", "/branches")) as { id: string; is_main: boolean }[];
  const junior = branches.find((b) => !b.is_main)!.id;
  const klass = (await call(request, users.admin, "POST", "/students/classes", { name: `Junior ${RUN}`, level_order: 1, branch_id: junior })).id as string;
  const section = (await call(request, users.admin, "POST", "/students/sections", { name: "A", class_id: klass })).id as string;
  const child = `Junior Child ${RUN}`;
  const student = await addStudent(request, section, child, 1);
  const head = ((await call(request, users.admin, "GET", "/fees/heads")) as { id: string; name: string }[]).find((h) => h.name === TRANSPORT)!.id;
  await call(request, users.admin, "PUT", `/fees/structures/${klass}`, { items: [{ fee_head_id: head, amount_minor: 66668 }] });
  const body = { class_id: klass, period: thisMonth, due_date: today };
  const challan = (await call(request, users.admin, "POST", "/fees/challans/generate", body)).challan_ids[0] as string;
  const [wholeBefore, mainBefore] = [await todayOf(request), await todayOf(request, users.main)];
  const res = await pay(request, users.accountant, student, 11111);
  expect(res.status()).toBe(201);
  const payment = (await res.json()).id as string;
  expect((await todayOf(request)).total_minor - wholeBefore.total_minor).toBe(11111);
  expect(await todayOf(request, users.main)).toEqual(mainBefore);

  for (const path of [`/fees/challans/${challan}`, `/fees/payments/${payment}`, `/fees/students/${student}`]) {
    expect(await status(request, users.main, "GET", path), path).toBe(404);
  }
  expect(await call(request, users.main, "GET", `/fees/students?q=${encodeURIComponent(child)}`)).toEqual([]);
  expect((await call(request, users.main, "GET", `/fees/challans?class_id=${klass}`)).total).toBe(0);
  expect((await pay(request, users.main, student, 100)).status()).toBe(404);
  expect(await status(request, users.main, "POST", "/fees/challans/preview", body)).toBe(404);
  expect(await status(request, users.main, "POST", "/fees/challans/generate", body)).toBe(404);
  expect(await status(request, users.main, "PUT", `/fees/structures/${klass}`, { items: [] })).toBe(404);
  expect(await status(request, users.main, "POST", "/fees/heads", { name: `Branch head ${RUN}` }), "heads are school-wide").toBe(403);
  // The main campus is still theirs.
  expect(await status(request, users.main, "GET", `/fees/students/${students.voided.id}`)).toBe(200);

  await signIn(page, "accountant-main");
  for (const url of [`/admin/fees/students/${student}`, `/admin/fees/receipts/${payment}`, `/admin/fees/challans/${challan}`, `/admin/fees/collect?student=${student}`]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { name: "Page not found" }).or(main(page).getByText("This item no longer exists")), url).toBeVisible();
  }
  await page.goto(`/admin/fees?q=${encodeURIComponent(child)}`);
  await expect(main(page)).toContainText("No challans match these filters.");
  await page.goto("/admin/fees/generate");
  const classes = page.getByRole("combobox", { name: /^Class/ }).locator("option");
  await expect(classes.filter({ hasText: CLASS })).toHaveCount(1); // the list has loaded
  const options = await classes.allInnerTexts();
  expect(options).toContain(CLASS);
  expect(options).not.toContain(`Junior ${RUN}`);
});

test("module off: menu, pages and API are closed; on again: the same money", async ({ page, request }) => {
  test.setTimeout(120_000);
  const before = await history(request, "parts");
  const payment = before.payments[0]!.id;
  const challan = before.challans[0]!.id;
  await platform!.set(false);
  try {
    for (const [who, token] of [["admin", users.admin], ["accountant", users.accountant]] as const) {
      for (const path of ["/fees", "/fees/challans", `/fees/challans/${challan}`, `/fees/payments/${payment}`, `/fees/students/${students.parts.id}`, "/fees/defaulters", "/fees/collections/today"]) {
        expect(await status(request, token, "GET", path), `${who} ${path}`).toBe(403);
      }
    }
    expect((await pay(request, users.accountant, students.voided.id, 100)).status()).toBe(403);
    expect(await status(request, users.principal, "POST", `/fees/payments/${payment}/reverse`, { reason: "off" })).toBe(403);
    expect(await status(request, users.admin, "POST", "/fees/challans/generate", { class_id: classId, period: nextMonth, due_date: today })).toBe(403);
    await signIn(page, "admin");
    await expect(page.getByRole("link", { name: "Fees", exact: true })).toHaveCount(0);
    for (const url of ["/admin/fees", "/admin/fees/generate", collectUrl("voided"), `/admin/fees/receipts/${payment}`]) {
      await page.goto(url);
      await expect.poll(async () => /\/(home|parent)$/.test(page.url()) || (await page.getByText("No access", { exact: true }).or(page.getByRole("heading", { name: "Page not found" })).isVisible()), { message: url }).toBe(true);
      await expect(page.locator("body")).not.toContainText("Rs ");
    }
    const theirs = await login(request, "admin", OTHER);
    expect(await status(request, theirs, "GET", "/fees/challans", undefined, OTHER), "al-noor is not affected").toBe(200);
  } finally {
    await platform!.set(true);
  }
  expect(await history(request, "parts")).toEqual(before);
});

test("both schools: total - allocations = balance on every challan", async ({ request }) => {
  test.setTimeout(180_000);
  for (const school of [S, OTHER]) {
    const token = await login(request, "admin", school);
    const all: Challan[] = [];
    for (let n = 1; ; n++) {
      const list = await call(request, token, "GET", `/fees/challans?page=${n}&page_size=200`, undefined, school);
      all.push(...list.items);
      if (all.length >= list.total) break;
    }
    expect(all.length).toBeGreaterThan(0);
    const wrong: string[] = [];
    for (const row of all) {
      const d = await call(request, token, "GET", `/fees/challans/${row.id}`, undefined, school);
      const items = sum((d.items as { amount_minor: number }[]).map((i) => i.amount_minor));
      const paid = sum((d.payments as { amount_minor: number }[]).map((p) => p.amount_minor));
      const balance = d.status === "void" ? 0 : d.total_minor - paid;
      if (items !== d.total_minor || paid !== d.paid_minor || d.balance_minor !== balance || paid < 0 || paid > d.total_minor || (d.status === "void" && paid !== 0)) wrong.push(d.challan_no);
    }
    expect(wrong, school).toEqual([]);
  }
});
