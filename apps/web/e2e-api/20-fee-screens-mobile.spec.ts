import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type BrowserContext, type Locator, type Page } from "@playwright/test";

// M4 discounts and reports, phone pass: layout at 4 widths (also right-to-left), what is on screen after an
// action on a 360x640 phone, dropped connection, focus, print. Money is written only in city-grammar, on one
// reusable class (long and Urdu names, a challan for every month of the session); al-noor is only read.
// The fees module and the discount limit are put back as they were found.
const SIZES = [[360, 640], [390, 844], [768, 1024], [1280, 800]] as const;
const SMALL = { width: 360, height: 640 };
const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const CLASS = "Mobile Screens";
const HEAD = "Screens Tuition and Annual Development Charges";
const EXTRA = "Screens Transport";
const LONG = ["Muhammad Abdul Rehman Siddiqui", "Chaudhry-Qureshi-Nizamuddinpurwala"] as const;
const URDU = ["محمد عبدالرحمٰن", "صدیقی قریشی نظام الدین پوری"] as const;
const FEE = 123456750;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

const tokens = {} as Record<"admin" | "accountant" | "principal", string>;
let student = "";
let urdu = "";
let classId = "";
let extraHead = "";
let months: string[] = [];
let heldMonth = ""; // the last month of the session: the Urdu-named student is held there, so never billed
let lastDay = "";
let challan = "";
let receipt = "";
let paidTwice = ""; // a receipt for a month that already had a payment
let limitBefore = 0;
let restoreFees: (() => Promise<void>) | null = null;
let console_: APIRequestContext | null = null;

async function call(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) {
  const headers: Record<string, string> = { "X-Tenant": school };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await request.fetch(`${API}/api/v1${path}`, { method, headers, data });
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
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

type Discount = { id: string; student_id: string; fee_head_id: string; status: string; first_period: string };
const discounts = async (request: APIRequestContext, who: string) =>
  (await call(request, tokens.admin, "GET", `/fees/discounts?student_id=${who}&page_size=200`)).items as Discount[];
const ask = (request: APIRequestContext, data: Record<string, unknown>) =>
  call(request, tokens.accountant, "POST", "/fees/discounts", { reason: "Screens check: a long reason so that it wraps over more than one line on a small phone", ...data }) as Promise<Discount>;
const limit = (request: APIRequestContext, limit_pct: number) => call(request, tokens.admin, "PUT", "/fees/discount-settings", { limit_pct });

/** Withdraw or end everything on the extra head, so each run (and each test) starts with no request on it. */
async function clearExtra(request: APIRequestContext) {
  for (const d of await discounts(request, urdu)) {
    if (d.fee_head_id !== extraHead || (d.status !== "pending" && d.status !== "approved")) continue;
    await call(request, tokens.admin, "POST", `/fees/discounts/${d.id}/end`, { reason: "Screens check done" });
  }
}
const askExtra = async (request: APIRequestContext) => {
  await clearExtra(request);
  return ask(request, { student_id: urdu, fee_head_id: extraHead, type: "percent", value: 25, first_period: months[0], last_period: months[11] });
};

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(240_000);
  console_ = await playwright.request.newContext();
  const r = await playwright.request.newContext();
  restoreFees = await feesOn(console_);
  for (const who of ["admin", "accountant", "principal"] as const) {
    tokens[who] = (await call(r, null, "POST", "/auth/login", { username: who, password: PW })).access_token;
  }
  const api = (method: string, path: string, data?: unknown) => call(r, tokens.admin, method, path, data);
  limitBefore = (await api("GET", "/fees/discount-settings")).limit_pct;
  await limit(r, 0);
  const branch = ((await api("GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;
  type Klass = { id: string; name: string; sections: { id: string; student_count: number }[] };
  const klass: Klass =
    ((await api("GET", "/students/classes")) as Klass[]).find((c) => c.name === CLASS) ??
    (await api("POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch }));
  classId = klass.id;
  const found = klass.sections?.[0];
  const section = found?.id ?? (await api("POST", "/students/sections", { name: "A", class_id: klass.id })).id;
  if (!found?.student_count) {
    for (const [i, [first_name, last_name]] of [LONG, URDU].entries()) {
      await api("POST", "/students", { first_name, last_name, section_id: section, roll_no: i + 1, guardians: [{ first_name: "Guardian", relation: "father" }] });
    }
  }
  const id = async (name: string) =>
    ((await api("GET", `/fees/students?q=${encodeURIComponent(name)}`)) as { student_id: string; class_name: string | null }[]).find((s) => s.class_name === CLASS)!.student_id;
  student = await id(LONG[1]);
  urdu = await id(URDU[1]);
  const heads = (await api("GET", "/fees/heads")) as { id: string; name: string }[];
  const headOf = async (name: string) => heads.find((h) => h.name === name)?.id ?? (await api("POST", "/fees/heads", { name, frequency: "monthly" })).id;
  const tuition = await headOf(HEAD);
  extraHead = await headOf(EXTRA);
  await api("PUT", `/fees/structures/${classId}`, { items: [{ fee_head_id: tuition, amount_minor: FEE }, { fee_head_id: extraHead, amount_minor: 200000 }] });
  const today = (await api("GET", "/fees/collections/today")).date as string;
  months = (await api("GET", `/fees/reports/fee-list?class_id=${classId}`)).months;
  expect(months).toHaveLength(12);
  heldMonth = months[11]!;
  lastDay = `${heldMonth}-10`;
  if (!(await discounts(r, student)).some((d) => d.status === "approved" && d.fee_head_id === tuition)) {
    const d = await ask(r, { student_id: student, fee_head_id: tuition, type: "percent", value: 10, first_period: months[0], last_period: months[11] });
    await call(r, tokens.principal, "POST", `/fees/discounts/${d.id}/approve`, { reason: "Sibling" });
  }
  // Within the limit today, above it when the limit is back at 0: that month the student is held.
  if (!(await discounts(r, urdu)).some((d) => d.status === "approved" && d.fee_head_id === tuition)) {
    await limit(r, 50);
    await ask(r, { student_id: urdu, fee_head_id: tuition, type: "fixed", value: 50000, first_period: heldMonth, last_period: heldMonth });
    await limit(r, 0);
  }
  const theirs = ((await api("GET", `/fees/students/${urdu}`)) as { challans: { id: string; period: string; status: string }[] }).challans;
  for (const c of theirs.filter((c) => c.period === heldMonth && c.status !== "void")) {
    await call(r, tokens.principal, "POST", `/fees/challans/${c.id}/void`, { reason: "Screens check" });
  }
  for (const period of months) await api("POST", "/fees/challans/generate", { class_id: classId, section_id: null, period, due_date: today, extra_head_ids: [] });
  type Fees = { challans: { id: string; period: string; status: string }[]; payments: { id: string; reverses_payment_id: string | null }[] };
  let fees = (await api("GET", `/fees/students/${student}`)) as Fees;
  if (!fees.payments.length) {
    await call(r, tokens.accountant, "POST", "/fees/payments", { student_id: student, amount_minor: 150000050, method: "bank", reference: "HBL-TRANSFER-00012345678901234567890123456789", idempotency_key: crypto.randomUUID() });
    fees = await api("GET", `/fees/students/${student}`);
  }
  challan = fees.challans.find((c) => c.period === months[11] && c.status !== "void")!.id;
  if (fees.payments.filter((p) => !p.reverses_payment_id).length < 2) {
    await call(r, tokens.accountant, "POST", "/fees/payments", { student_id: student, amount_minor: 10000, method: "cash", idempotency_key: crypto.randomUUID() });
    fees = await api("GET", `/fees/students/${student}`);
  }
  const paid = fees.payments.filter((p) => !p.reverses_payment_id);
  receipt = paid.at(-1)!.id;
  paidTwice = paid[0]!.id;
  await clearExtra(r);
  await r.dispose();
});

test.afterAll(async ({ playwright }) => {
  const r = await playwright.request.newContext();
  if (tokens.admin) {
    await clearExtra(r);
    await limit(r, limitBefore);
  }
  await restoreFees?.();
  await r.dispose();
  await console_?.dispose();
});

async function signIn(page: Page, username: string, school = S) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}
/** Sideways scroll of the page and targets under 44px (a checkbox counts by its label). */
const audit = (page: Page) =>
  page.evaluate(() => {
    const small: string[] = [];
    const targets = "main a[href],main button,main input:not([type=hidden]):not([type=checkbox]),main select,main summary,main label:has(input[type=checkbox]),header a,header button,nav a";
    for (const el of document.querySelectorAll<HTMLElement>(targets)) {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      if (r.height < 43.5 || r.width < 43.5) small.push(`${el.tagName} ${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...new Set(small)].slice(0, 8) };
  });
const fine = { overflow: 0, small: [] };
const snap = async (page: Page, set: "discounts" | "reports" | "pdf", name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `../../docs/handoffs/screens/m4-fees-${set}/${name}.png` });
};
/** Every width, left-to-right and right-to-left (Urdu). */
async function widths(page: Page, where: string) {
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    for (const dir of ["ltr", "rtl"]) {
      await page.evaluate((d) => (document.documentElement.dir = d), dir);
      expect.soft(await audit(page), `${width} ${dir} ${where}`).toEqual(fine);
    }
    await page.evaluate(() => (document.documentElement.dir = "ltr"));
  }
  await page.setViewportSize(SMALL);
}
async function visit(page: Page, path: string) {
  await page.goto(path, { waitUntil: "networkidle" });
  await widths(page, path.replace(/[0-9a-f-]{36}/g, ":id"));
}
const seen = async (...items: Locator[]) => {
  for (const item of items) await expect.soft(item).toBeInViewport({ ratio: 1 });
};
const main = (page: Page) => page.locator("main");
const extraCard = (page: Page) => main(page).getByRole("article", { name: new RegExp(`${EXTRA}, 25% off`) }).filter({ hasNotText: "Screens check done" });

test("discount screens: every width and right-to-left", async ({ page, request }) => {
  test.setTimeout(240_000);
  await askExtra(request);
  await signIn(page, "principal");
  for (const tab of ["pending", "active", "all"]) {
    await visit(page, `/admin/fees/discounts?tab=${tab}`);
    await snap(page, "discounts", `list-${tab}-360`);
  }
  await extraCard(page).first().getByRole("button", { name: "Reject" }).click();
  await widths(page, "decision open");
  await visit(page, `/admin/fees/students/${urdu}`);
  await page.getByRole("button", { name: "Ask for a discount" }).click();
  await widths(page, "ask form");
  await visit(page, `/admin/fees/challans/${challan}`);
  await snap(page, "discounts", "challan-360");
  await visit(page, `/admin/fees/receipts/${receipt}`);
  await page.goto("/admin/fees/generate");
  await page.getByRole("combobox", { name: /^Class/ }).selectOption(classId);
  await page.getByRole("textbox", { name: "Month", exact: true }).fill(heldMonth);
  await page.getByLabel("Due date").fill(lastDay);
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(main(page)).toContainText("These students get no challan");
  await seen(page.getByRole("heading", { name: "Check before creating" }));
  await widths(page, "generate preview with a held student");
  await snap(page, "discounts", "generate-held-360");
});

test("challan and receipt on paper", async ({ page }) => {
  await signIn(page, "accountant");
  for (const [path, name] of [[`/admin/fees/challans/${challan}`, "challan"], [`/admin/fees/receipts/${receipt}`, "receipt"]] as const) {
    await page.goto(path);
    await page.emulateMedia({ media: "print" });
    await page.setViewportSize({ width: 718, height: 1047 }); // A4 inside 10mm margins
    expect.soft((await audit(page)).overflow, `${name} wider than the paper`).toBe(0);
    await expect.soft(page.getByRole("button")).toHaveCount(0);
    const pdf = (await page.pdf({ format: "A4" })).toString("latin1");
    expect.soft(pdf.match(/\/Type\s*\/Page(?!s)/g)?.length, `${name} pages`).toBe(1);
    await snap(page, "discounts", `${name}-print`);
    await page.emulateMedia({ media: "screen" });
    await page.setViewportSize(SMALL);
  }
});

test("small phone: a discount is asked, the outcome and mistakes are on screen, nothing typed is lost", async ({ page, context, request }) => {
  test.setTimeout(180_000);
  await clearExtra(request);
  await signIn(page, "accountant");
  await page.setViewportSize(SMALL);
  await page.goto(`/admin/fees/students/${urdu}`);
  const opener = page.getByRole("button", { name: "Ask for a discount" });
  const form = page.getByRole("form", { name: "Ask for a discount" });
  await opener.click();
  await expect.soft(form.getByLabel("Fee head"), "focus goes into the form").toBeFocused();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect.soft(opener, "focus comes back after cancel").toBeFocused();
  await opener.click();
  await form.getByLabel("Fee head").selectOption(extraHead);
  await form.getByRole("button", { name: "Save discount" }).click();
  const percent = form.getByLabel("Percent (1 to 100)");
  await expect.soft(percent, "first mistake gets the focus").toBeFocused();
  await seen(percent);
  await percent.fill("25");
  await form.getByLabel("Last month").fill(months[11]!);
  await form.getByLabel("Reason", { exact: true }).fill("Staff child");

  await context.setOffline(true);
  await form.getByRole("button", { name: "Save discount" }).click();
  await expect(form.getByRole("alert")).toBeVisible();
  await seen(form.getByRole("alert"));
  await expect(form.getByLabel("Reason", { exact: true })).toHaveValue("Staff child");
  await expect(page.getByText(/(Discount|Request) saved/)).toHaveCount(0);
  await context.setOffline(false);

  await page.route("**/*", async (route) => {
    if (route.request().method() === "POST") await new Promise((done) => setTimeout(done, 3000));
    await route.fallback();
  });
  await form.getByRole("button", { name: "Save discount" }).click();
  await expect(form.getByRole("button", { name: /^Saving/ })).toBeDisabled();
  const saved = main(page).getByRole("status").filter({ hasText: /(Discount|Request) saved/ });
  await expect(saved).toBeVisible();
  await seen(saved);
  await page.unrouteAll();
});

test("small phone: approve, end and the school limit, also without a connection", async ({ page, context, request }) => {
  test.setTimeout(180_000);
  await askExtra(request);
  await signIn(page, "principal");
  await page.setViewportSize(SMALL);
  await page.goto(`/admin/fees/students/${urdu}`);
  const card = extraCard(page).first();
  const approve = card.getByRole("button", { name: "Approve", exact: true });
  await approve.click();
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect.soft(approve, "focus comes back after cancel").toBeFocused();
  await approve.click();
  await expect(card.getByLabel("Reason")).toBeFocused();
  await card.getByLabel("Reason").fill("Board decision");

  await context.setOffline(true);
  await card.getByRole("button", { name: "Confirm approval" }).click();
  await expect(card.getByRole("alert")).toBeVisible();
  await seen(card.getByRole("alert"));
  await expect(card.getByLabel("Reason")).toHaveValue("Board decision");
  await context.setOffline(false);

  await card.getByRole("button", { name: "Confirm approval" }).click();
  await expect(card).toContainText("Approved by");
  await expect.soft(card.getByRole("button", { name: "Confirm approval" }), "the approve box is gone").toHaveCount(0);
  await expect.soft(card.getByRole("button", { name: "End discount" })).toBeVisible();

  // On the list: the confirmation is on screen although the card was far down.
  await askExtra(request);
  await page.goto("/admin/fees/discounts");
  const waiting = extraCard(page).first();
  await waiting.getByRole("button", { name: "Approve", exact: true }).click();
  await waiting.getByLabel("Reason").fill("Merit");
  await waiting.getByRole("button", { name: "Confirm approval" }).click();
  const done = main(page).getByRole("status").filter({ hasText: "Discount approved." });
  await expect(done).toBeVisible();
  await seen(done);

  const box = page.getByLabel("Limit in percent");
  const saveLimit = page.getByRole("button", { name: "Save limit" });
  await box.fill("101");
  await saveLimit.click();
  await expect(main(page)).toContainText("Enter a whole number from 0 to 100.");
  await seen(box, main(page).getByText("Enter a whole number from 0 to 100."));
  await box.fill("7");
  await context.setOffline(true);
  await saveLimit.click();
  await expect(main(page).getByRole("alert")).toBeVisible();
  await seen(main(page).getByRole("alert"));
  await expect(box).toHaveValue("7");
  await context.setOffline(false);
});

test("reports: every width and right-to-left, sticky names, CSV on a phone, print", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "accountant");
  await page.setViewportSize(SMALL);
  await visit(page, "/admin/fees/reports");
  await snap(page, "reports", "collection-360");
  await visit(page, "/admin/fees/reports?from=2000-01-01&to=2000-01-02");
  await visit(page, "/admin/fees/reports?from=2026-01-02&to=2026-01-01");
  await seen(main(page).getByRole("alert"));
  await visit(page, `/admin/fees/reports/month?period=${months[0]}`);
  await snap(page, "reports", "month-360");
  await main(page).getByRole("link", { name: new RegExp(CLASS) }).click();
  await widths(page, "challan list of a class, from the month report");
  await visit(page, `/admin/fees/reports/fee-list?class_id=${classId}`);
  await snap(page, "reports", "fee-list-360");
  await main(page).locator("tbody tr").first().scrollIntoViewIfNeeded();
  await snap(page, "reports", "fee-list-360-student");

  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download CSV" }).click()]);
  expect(file.suggestedFilename()).toContain(".csv");
  await expect(page).toHaveURL(/fee-list\?class_id=/);

  await page.setViewportSize({ width: 1280, height: 800 });
  const name = main(page).locator("tbody th").first();
  const x = (await name.boundingBox())!.x;
  await main(page).locator("table").evaluate((t) => (t.parentElement!.scrollLeft = 10_000));
  expect.soft((await name.boundingBox())!.x, "name stays while the months scroll").toBe(x);
  await snap(page, "reports", "fee-list-1280-scrolled");

  for (const path of [`/admin/fees/reports/month?period=${months[0]}`, `/admin/fees/reports/fee-list?class_id=${classId}`, "/admin/fees/reports"]) {
    await page.goto(path);
    await page.emulateMedia({ media: "print" });
    await page.setViewportSize({ width: path.includes("fee-list") ? 1047 : 718, height: 720 });
    expect.soft((await audit(page)).overflow, `${path} wider than the paper`).toBe(0);
    if (path.includes("fee-list")) await snap(page, "reports", "fee-list-print");
    await page.emulateMedia({ media: "screen" });
  }
});

test("role editor with the other rights on a phone (al-noor, nothing saved)", async ({ page, request }) => {
  const token = (await call(request, null, "POST", "/auth/login", { username: "admin", password: PW }, "al-noor")).access_token;
  const roles = (await call(request, token, "GET", "/roles", undefined, "al-noor")) as { id: string; key: string }[];
  await signIn(page, "admin", "al-noor");
  await visit(page, `/admin/settings/roles/${roles.find((r) => r.key === "accountant")!.id}`);
  await page.getByRole("checkbox", { name: "Fees: Approve discounts" }).scrollIntoViewIfNeeded();
  await snap(page, "discounts", "role-other-rights-360");
});

/** Puts the button at the bottom edge of the screen, where a thumb finds it, and taps. */
async function tapLow(button: Locator) {
  await button.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await button.click();
}
const answer = (page: Page, status: number, wait = 0) =>
  page.route("**/admin/fees/pdf/**", async (route) => {
    if (wait) await new Promise((done) => setTimeout(done, wait));
    await route.fulfill({ status });
  });

/** One PDF button: slow line, second tap, refusals, lost line, then the real file. Everything said is on screen. */
async function pdfButton(page: Page, context: BrowserContext, name: string) {
  await page.setViewportSize(SMALL);
  const button = main(page).getByRole("button", { name });
  const alert = main(page).getByRole("alert").filter({ hasText: /PDF|print|long|connection/ });
  const url = page.url();
  const tabs = context.pages().length;
  let asked = 0;
  page.on("request", (r) => (asked += r.url().includes("/admin/fees/pdf/") ? 1 : 0));
  await answer(page, 503, 5000);
  await button.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await button.dblclick();
  const busy = main(page).getByRole("button", { name: /^Making the PDF/ });
  await expect(busy).toBeDisabled();
  await seen(busy, main(page).getByText("Please stay on this page", { exact: false }));
  await expect(alert).toContainText("busy or not available", { timeout: 15_000 });
  await seen(alert);
  expect(asked, "a second tap starts no second file").toBe(1);
  await page.unrouteAll();
  await answer(page, 504);
  await tapLow(button);
  await expect(alert).toContainText("took too long");
  await seen(alert);
  await page.unrouteAll();
  await context.setOffline(true);
  await tapLow(button);
  await expect(alert).toContainText("The connection was lost");
  await seen(alert);
  await context.setOffline(false);
  await button.evaluate((el) => el.scrollIntoView({ block: "end" }));
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 120_000 }), button.click()]);
  const save = main(page).getByRole("link", { name: "Save the PDF" });
  await expect(save).toBeVisible();
  await seen(save, main(page).getByText("The PDF is ready", { exact: false }));
  await expect(alert).toHaveCount(0);
  await expect(button).toBeEnabled();
  await expect.soft(button, "the focus is not lost").toBeFocused();
  expect([page.url(), context.pages().length]).toEqual([url, tabs]);
  await widths(page, `${name}, file ready`);
  return file;
}

test("PDF buttons on a small phone: challan and family slip", async ({ page, context }) => {
  test.setTimeout(240_000);
  await signIn(page, "accountant");
  await page.goto(`/admin/fees/challans/${challan}`);
  await pdfButton(page, context, "Download PDF");
  await snap(page, "pdf", "challan-pdf-ready-360");
  await page.goto(`/admin/fees/students/${student}`);
  await pdfButton(page, context, "Family slip (PDF)");
});

test("PDF of a whole class: from the challan list and after generating", async ({ page, context }) => {
  test.setTimeout(300_000);
  await signIn(page, "accountant");
  await page.setViewportSize(SMALL);
  await page.goto(`/admin/fees?class_id=${classId}&period=${months[11]}`);
  await main(page).locator("summary").filter({ hasText: "Print class challans" }).click();
  await widths(page, "class print open");
  const file = await pdfButton(page, context, "Make the PDF");
  if (process.env.PDF_OUT) await file.saveAs(process.env.PDF_OUT);
  await snap(page, "pdf", "class-print-ready-360");
  // Nothing new is created: every challan of this month is there already.
  await page.goto("/admin/fees/generate");
  await page.getByRole("combobox", { name: /^Class/ }).selectOption(classId);
  await page.getByRole("textbox", { name: "Month", exact: true }).fill(months[0]!);
  await page.getByLabel("Due date").fill(lastDay);
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("heading", { name: "Check before creating" })).toBeVisible();
});

test("no connection: void, reverse, setup and generate say so on screen and keep the text", async ({ page, context, request }) => {
  test.setTimeout(240_000);
  const unsure = main(page).getByRole("alert").filter({ hasText: "we do not know if this was done" }).last();
  /** Tap with the line down; the message and the typed text are still there. */
  const lost = async (button: Locator, box?: [Locator, string]) => {
    await context.setOffline(true);
    await tapLow(button);
    await expect(unsure).toBeVisible();
    await seen(unsure);
    if (box) await expect(box[0]).toHaveValue(box[1]);
    await context.setOffline(false);
  };
  await signIn(page, "principal");
  await page.setViewportSize(SMALL);
  for (const [path, open, confirm] of [[`/admin/fees/challans/${challan}`, "Void challan", "Confirm void"], [`/admin/fees/receipts/${receipt}`, "Reverse payment", "Confirm reversal"]] as const) {
    await page.goto(path, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: open }).click();
    const reason = page.getByLabel("Reason", { exact: true });
    await reason.fill("Phone check, never saved");
    await lost(page.getByRole("button", { name: confirm }), [reason, "Phone check, never saved"]);
  }
  await signIn(page, "admin");
  await page.setViewportSize(SMALL);
  await page.goto("/admin/fees/setup", { waitUntil: "networkidle" });
  const head = page.getByLabel("Fee head name").last();
  await head.fill("Never saved head");
  await lost(page.getByRole("button", { name: "Add fee head" }), [head, "Never saved head"]);
  await page.locator("main summary").filter({ hasText: CLASS }).click();
  const fees = page.getByRole("form", { name: `Fees of ${CLASS}` });
  const amount = fees.getByRole("textbox").first();
  await amount.fill("123");
  await lost(fees.getByRole("button", { name: "Save class fees" }), [amount, "123"]);

  // The held student fits a higher limit, so there is one challan to confirm; the line drops before it.
  await limit(request, 50);
  await page.goto("/admin/fees/generate", { waitUntil: "networkidle" });
  await page.getByRole("combobox", { name: /^Class/ }).selectOption(classId);
  await page.getByRole("textbox", { name: "Month", exact: true }).fill(heldMonth);
  await page.getByLabel("Due date").fill(lastDay);
  await page.getByRole("button", { name: "Preview" }).click();
  await lost(page.getByRole("button", { name: /^Create challans/ }));
  await limit(request, 0);
});

test("receipt with discount and earlier payment: every width and on paper", async ({ page }) => {
  await signIn(page, "accountant");
  for (const id of [receipt, paidTwice]) {
    await visit(page, `/admin/fees/receipts/${id}`);
    await page.emulateMedia({ media: "print" });
    await page.setViewportSize({ width: 718, height: 1047 });
    expect.soft((await audit(page)).overflow, "wider than the paper").toBe(0);
    expect.soft((await page.pdf({ format: "A4" })).toString("latin1").match(/\/Type\s*\/Page(?!s)/g)?.length, "pages").toBe(1);
    await page.emulateMedia({ media: "screen" });
  }
  await page.goto(`/admin/fees/receipts/${paidTwice}`);
  await expect(main(page)).toContainText("Paid earlier");
  await page.emulateMedia({ media: "print" });
  await page.setViewportSize({ width: 718, height: 1047 });
  await snap(page, "pdf", "receipt-print");
});
