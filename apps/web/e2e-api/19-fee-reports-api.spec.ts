import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M4 fee reports: the three screens, their CSV downloads and print. Money is written only in city-grammar
// (one new class per run); al-noor is read only. The fees module is put back as it was found.
const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const CLASS = `Reports ${RUN}`;
const HEAD = `Reports Tuition ${RUN}`;
const LONG = `Muhammad Abdul Rehman Siddiqui-Chaudhry ${RUN}`;
const URDU = "احمد خان";
const FEE = 123456750; // Rs 1,234,567.50

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

const tokens = {} as Record<"admin" | "accountant" | "principal", string>;
let classId = "";
let sectionId = "";
let today = "";
let month = "";
let paidReceipt = "";
let platform: { set: (enabled: boolean) => Promise<void>; was: boolean } | null = null;
let console_: APIRequestContext | null = null; // kept open: afterAll restores the module with it

async function call(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) {
  const headers: Record<string, string> = { "X-Tenant": school };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await request.fetch(`${API}/api/v1${path}`, { method, headers, data });
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.headers()["content-type"]?.startsWith("text/csv") ? res.body() : res.json();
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

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(180_000);
  const r = await playwright.request.newContext();
  console_ = await playwright.request.newContext();
  platform = await feesModule(console_);
  if (!platform.was) await platform.set(true);
  for (const who of ["admin", "accountant", "principal"] as const) {
    tokens[who] = (await call(r, null, "POST", "/auth/login", { username: who, password: PW })).access_token;
  }
  const api = (method: string, path: string, data?: unknown) => call(r, tokens.admin, method, path, data);
  const branch = ((await api("GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;
  classId = (await api("POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch })).id;
  sectionId = (await api("POST", "/students/sections", { name: "A", class_id: classId })).id;
  const students: string[] = [];
  for (const [i, name] of [LONG, `${URDU} ${RUN}`].entries()) {
    const [first_name, ...rest] = name.split(" ");
    const guardians = [{ first_name: "Guardian", relation: "father" }];
    students.push((await api("POST", "/students", { first_name, last_name: rest.join(" "), section_id: sectionId, roll_no: i + 1, guardians })).id);
  }
  const head = await api("POST", "/fees/heads", { name: HEAD, frequency: "monthly" });
  await api("PUT", `/fees/structures/${classId}`, { items: [{ fee_head_id: head.id, amount_minor: FEE }] });
  today = (await api("GET", "/fees/collections/today")).date;
  month = today.slice(0, 7);
  await api("POST", "/fees/challans/generate", { class_id: classId, section_id: null, period: month, due_date: today, extra_head_ids: [] });
  const pay = (student_id: string, amount_minor: number) =>
    call(r, tokens.accountant, "POST", "/fees/payments", { student_id, amount_minor, method: "cash", idempotency_key: crypto.randomUUID() });
  paidReceipt = (await pay(students[0]!, 10000050)).receipt_no;
  const second = await pay(students[1]!, FEE);
  await call(r, tokens.principal, "POST", `/fees/payments/${second.id}/reverse`, { reason: "Reports check" });
  await r.dispose();
});

test.afterAll(async () => {
  if (platform) await platform.set(platform.was);
  await console_?.dispose();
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
const rs = (minor: number) => {
  const abs = Math.abs(minor);
  const paisa = abs % 100;
  return `${minor < 0 ? "-" : ""}Rs ${Math.trunc(abs / 100).toLocaleString("en-US")}${paisa ? `.${String(paisa).padStart(2, "0")}` : ""}`;
};
/** No sideways scroll of the page, and every target in it at least 44px tall. */
async function layout(page: Page) {
  const found = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    small: [...document.querySelectorAll<HTMLElement>("main a[href],main button,main input:not([type=hidden]),main select")]
      .filter((el) => el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().height < 43.5)
      .map((el) => el.outerHTML.slice(0, 100)),
  }));
  expect(found, page.url()).toEqual({ overflow: 0, small: [] });
}
async function line(page: Page, testid: string, label: string, value: string) {
  const row = page.getByTestId(testid).locator("div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}`) }) }).last();
  await expect(row.locator("dd"), label).toHaveText(value);
}
/** Click "Download CSV" and return the file, checked against the API's own file byte for byte. */
async function download(page: Page, request: APIRequestContext, apiPath: string) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download CSV" }).click()]);
  const bytes = await readFile(await file.path());
  const direct = (await call(request, tokens.accountant, "GET", apiPath)) as Buffer;
  expect(bytes.length).toBe(direct.length);
  expect(bytes.equals(direct), "same file as the API").toBe(true);
  expect([...bytes.subarray(0, 3)], "UTF-8 BOM").toEqual([0xef, 0xbb, 0xbf]);
  return { name: file.suggestedFilename(), text: bytes.toString("utf8") };
}

test("collection: from the fees page, totals, receipts, quick picks, paging and download", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto("/admin/fees");
  await page.getByRole("link", { name: "Fee reports" }).click();
  await expect(page).toHaveURL(/\/admin\/fees\/reports$/);
  await expect(page.getByLabel("From")).toHaveValue(today);
  const report = await call(request, tokens.accountant, "GET", `/fees/reports/collection?from=${today}&to=${today}&page_size=200`);
  await line(page, "report-totals", "Collected", rs(report.totals.received_minor));
  await line(page, "report-totals", "Reversed", rs(-report.totals.reversed_minor));
  await line(page, "report-totals", "Net collected", rs(report.totals.net_minor));
  for (const title of ["By day", "By method", "By cashier"]) await expect(main(page).getByRole("region", { name: title })).toBeVisible();
  const lines = main(page).getByRole("region", { name: "Receipts and reversals" });
  await expect(lines).toContainText(`of ${report.total_lines}, oldest first.`);
  await layout(page);

  // The newest lines are on the last page; a row opens its receipt.
  const pages = Math.ceil(report.total_lines / 50);
  if (pages > 1) {
    await lines.getByRole("link", { name: "Next" }).click();
    await expect(page).toHaveURL(/page=2/);
    await page.goto(`/admin/fees/reports?from=${today}&to=${today}&page=${pages}`);
  }
  await expect(lines).toContainText("Reversal of");
  await lines.getByRole("link", { name: new RegExp(`${paidReceipt} · Collected`) }).click();
  await expect(page).toHaveURL(/\/admin\/fees\/receipts\//);

  await page.goto("/admin/fees/reports");
  await page.getByRole("link", { name: "Last month" }).click();
  await expect(page).toHaveURL(/from=\d{4}-\d\d-01&to=/);
  await expect(page.getByRole("link", { name: "Last month" })).toHaveAttribute("aria-current", "true");
  await page.getByRole("link", { name: "This month" }).click();
  await expect(page.getByLabel("From")).toHaveValue(`${month}-01`);

  await page.goto(`/admin/fees/reports?from=${today}&to=2000-01-01`);
  await expect(main(page).getByRole("alert")).toHaveText("The From date cannot be after the To date.");
  await page.goto("/admin/fees/reports?from=1999-01-01&to=1999-01-01");
  await expect(main(page)).toContainText("No money was collected or reversed in these dates.");
  await layout(page);

  // A whole year of dev data: the file arrives complete, and no token is in the page.
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10);
  await page.goto(`/admin/fees/reports?from=${from}&to=${today}`);
  expect(await page.content()).not.toContain("eyJ");
  const file = await download(page, request, `/fees/reports/collection.csv?from=${from}&to=${today}`);
  expect(file.name).toBe(`collection-${from}-to-${today}.csv`);
  expect(file.text).toContain(paidReceipt);
  expect(file.text).toContain("Total");
  const res = await page.request.get(`/admin/fees/reports/download/collection?from=${from}&to=${today}`);
  expect(res.headers()["cache-control"]).toBe("no-store");

  await page.emulateMedia({ media: "print" });
  for (const hidden of [page.locator("header").first(), page.locator("aside"), page.getByRole("link", { name: "Download CSV" }), page.getByLabel("From")]) await expect(hidden).toBeHidden();
  await expect(page.getByTestId("report-totals")).toBeVisible();
});

test("month summary: class row with collected percent, link to its challans, download", async ({ page, request }) => {
  await signIn(page, "principal");
  await page.goto("/admin/fees/reports");
  await page.getByRole("link", { name: "Month summary" }).click();
  await expect(page.getByLabel("Month")).toHaveValue(month);
  const report = await call(request, tokens.principal, "GET", `/fees/reports/month?period=${month}`);
  await line(page, "school-total", "Billed", rs(report.total.billed_minor));
  await line(page, "school-total", "Still due", rs(report.total.outstanding_minor));
  const row = main(page).getByRole("link", { name: new RegExp(CLASS) });
  // Billed 2 x Rs 1,234,567.50; one paid Rs 100,000.50, the other was reversed.
  await expect(row).toContainText("Rs 2,469,135");
  await expect(row).toContainText("Rs 100,000.50");
  await expect(row).toContainText("Rs 2,369,134.50");
  await expect(row).toContainText("4%");
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await layout(page);
  }
  await page.setViewportSize({ width: 360, height: 800 });
  const file = await download(page, request, `/fees/reports/month.csv?period=${month}`);
  expect(file.text).toContain(CLASS);
  await row.click();
  await expect(page).toHaveURL(new RegExp(`period=${month}&class_id=${classId}&section_id=${sectionId}`));
  await expect(main(page).getByRole("link", { name: new RegExp(`${LONG}|${URDU}`) })).toHaveCount(2);
  await expect(page.getByRole("link", { name: "Show the whole class" })).toBeVisible();

  await page.goto("/admin/fees/reports/month?period=2000-01");
  await expect(main(page)).toContainText("No challans for January 2000.");
});

test("fee list: cards on a phone, sticky names on a desktop, status in words, download and print", async ({ page, request }) => {
  await signIn(page, "accountant");
  await page.goto("/admin/fees/reports/fee-list");
  await expect(main(page)).toContainText("Choose a class and press Show.");
  await page.getByRole("combobox", { name: "Class" }).selectOption(classId);
  await page.getByRole("button", { name: "Show" }).click();
  await line(page, "list-total", "Billed", "Rs 2,469,135");
  await line(page, "list-total", "Still due", "Rs 2,369,134.50");
  const row = main(page).locator("tbody tr").filter({ hasText: LONG });
  await expect(row.getByRole("link", { name: /Partly paid, Overdue|Partly paid/ })).toContainText("Due Rs 1,134,567");
  await expect(main(page).locator("tbody tr").filter({ hasText: URDU })).toContainText("Unpaid");
  await layout(page);

  const list = await call(request, tokens.accountant, "GET", `/fees/reports/fee-list?class_id=${classId}`);
  const file = await download(page, request, `/fees/reports/fee-list.csv?class_id=${classId}`);
  expect(file.name).toBe(`fee-list-${classId}.csv`);
  expect(file.text).toContain(URDU);
  expect(file.text).toContain(`${list.months[0]} billed`);

  await page.setViewportSize({ width: 1280, height: 800 });
  const name = row.locator("th");
  const before = (await name.boundingBox())!.x;
  const scrolled = await main(page).locator("table").evaluate((t) => {
    t.parentElement!.scrollLeft = 10_000;
    return t.parentElement!.scrollLeft;
  });
  expect(scrolled, "the months scroll").toBeGreaterThan(0);
  expect((await name.boundingBox())!.x).toBe(before);
  await layout(page);

  // A4 landscape with 10mm margins is about 1047px wide.
  await page.setViewportSize({ width: 1047, height: 720 });
  await page.emulateMedia({ media: "print" });
  for (const hidden of [page.locator("aside"), page.getByRole("link", { name: "Download CSV" }), page.getByRole("combobox", { name: "Class" })]) await expect(hidden).toBeHidden();
  await expect(main(page).locator("thead")).toBeVisible();
  const cut = await main(page).locator("table").evaluate((t) => t.scrollWidth - document.documentElement.clientWidth);
  expect(cut, "table wider than the paper").toBeLessThanOrEqual(0);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/fee-list-print.png`, fullPage: true });
  await page.emulateMedia({ media: "screen" });
  await page.setViewportSize({ width: 360, height: 800 });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/fee-list-360.png` });
  await row.getByRole("link", { name: /Partly paid/ }).click();
  await expect(page).toHaveURL(/\/admin\/fees\/challans\//);
});

test("no right, signed out, bad filters: no file", async ({ page }) => {
  const url = `/admin/fees/reports/download/month?period=${month}`;
  await signIn(page, "accountant");
  const bad = await page.request.get("/admin/fees/reports/download/month?period=nope", { maxRedirects: 0 });
  expect([bad.status(), bad.headers().location]).toEqual([303, "/admin/fees/reports/month?period=nope&download=failed"]);
  await page.goto("/admin/fees/reports/month?download=failed");
  await expect(main(page).getByRole("alert")).toContainText("could not be downloaded");
  expect((await page.request.get("/admin/fees/reports/download/other")).status()).toBe(404);

  await signIn(page, "parent");
  const refused = await page.request.get(url, { maxRedirects: 0 });
  expect(refused.status()).toBe(303);
  expect(await refused.text()).toBe("");
  await page.goto("/admin/fees/reports");
  await expect.poll(async () => /\/(home|parent)$/.test(page.url()) || (await page.getByText("No access", { exact: true }).isVisible())).toBe(true);

  await page.context().clearCookies({ name: /^fss_(at|rt)$/ });
  const out = await page.request.get(url, { maxRedirects: 0 });
  expect(out.headers().location).toContain("/login");
  expect(out.headers()["content-disposition"]).toBeUndefined();
});

test("al-noor read only: the three reports open at 360px", async ({ page }) => {
  await signIn(page, "admin", "al-noor");
  for (const path of ["/admin/fees/reports", "/admin/fees/reports/month", "/admin/fees/reports/fee-list"]) {
    await page.goto(path);
    await expect(main(page).getByRole("navigation", { name: "Fee reports" })).toBeVisible();
    await expect(main(page)).not.toContainText(CLASS);
    await layout(page);
  }
});

test("module off: report pages and downloads give nothing", async ({ page }) => {
  await signIn(page, "admin");
  await platform!.set(false);
  try {
    for (const path of ["/admin/fees/reports", "/admin/fees/reports/month", `/admin/fees/reports/fee-list?class_id=${classId}`]) {
      await page.goto(path);
      await expect.poll(async () => /\/(home|parent)$/.test(page.url()) || (await page.getByText("No access", { exact: true }).isVisible()), { message: path }).toBe(true);
      await expect(page.locator("body")).not.toContainText("Rs ");
    }
    const res = await page.request.get(`/admin/fees/reports/download/month?period=${month}`, { maxRedirects: 0 });
    expect(res.status()).toBe(303);
  } finally {
    await platform!.set(true);
  }
});
