import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";

// M4 PDF challans through the screens: real files (read with pdftotext), who gets them, and what the button
// says when there is no file. Money is written only in city-grammar (one new class per run); al-noor is read
// only. The fees module is put back as it was found.
const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const TEACHER = `e2e-qa22-${RUN}`;
const TEACHER_PW = "Teacher-pdf-pass-77!";
const CLASS = `Pdf ${RUN}`;
const HEAD = `Pdf Tuition ${RUN}`;
// A and B are brother and sister; B has paid, C has a full waiver, D's challan is void.
const NAMES = { A: `Asif Pdf${RUN}`, B: `Bushra Pdf${RUN}`, C: `Careem Pdf${RUN}`, D: `Danish Pdf${RUN}` } as const;
type Who = keyof typeof NAMES;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

const tokens = {} as Record<"admin" | "accountant" | "principal", string>;
const students = {} as Record<Who, string>;
const challans = {} as Record<Who, { id: string; challan_no: string }>;
let classId = "";
let sectionId = "";
let emptySectionId = "";
let today = "";
let month = "";
let platform: { set: (enabled: boolean) => Promise<void>; was: boolean } | null = null;
let console_: APIRequestContext | null = null; // kept open: afterAll restores the module with it

async function call(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) {
  const headers: Record<string, string> = { "X-Tenant": school };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await request.fetch(`${API}/api/v1${path}`, { method, headers, data });
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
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
  emptySectionId = (await api("POST", "/students/sections", { name: "B", class_id: classId })).id;
  let family: string | undefined;
  for (const [i, who] of (["A", "B", "C", "D"] as const).entries()) {
    const [first_name, last_name] = NAMES[who].split(" ");
    const guardians = [{ first_name: "Guardian", relation: "father" }];
    const body = { first_name, last_name, section_id: sectionId, roll_no: i + 1, guardians, ...(who === "B" ? { family_id: family } : {}) };
    students[who] = (await api("POST", "/students", body)).id;
    if (who === "A") family = (await api("GET", `/students/${students.A}`)).family.id;
  }
  const head = (await api("POST", "/fees/heads", { name: HEAD, frequency: "monthly" })).id;
  await api("PUT", `/fees/structures/${classId}`, { items: [{ fee_head_id: head, amount_minor: 123456750 }] });
  const role = ((await api("GET", "/roles")) as { id: string; key: string }[]).find((x) => x.key === "teacher")!.id;
  const user = await api("POST", "/users", { username: TEACHER, temporary_password: "Temp-pdf-pass-12345" });
  await api("POST", `/users/${user.id}/roles`, { role_id: role, branch_id: null });
  const first = (await call(r, null, "POST", "/auth/login", { username: TEACHER, password: "Temp-pdf-pass-12345" })).access_token;
  await r.fetch(`${API}/api/v1/auth/change-password`, { method: "POST", headers: { "X-Tenant": S, Authorization: `Bearer ${first}` }, data: { current_password: "Temp-pdf-pass-12345", new_password: TEACHER_PW } });
  today = (await api("GET", "/fees/collections/today")).date;
  month = today.slice(0, 7);
  const waiver = await api("POST", "/fees/discounts", { student_id: students.C, fee_head_id: head, type: "waiver", value: null, first_period: month, last_period: month, reason: "Orphan" });
  if (waiver.status === "pending") await call(r, tokens.principal, "POST", `/fees/discounts/${waiver.id}/approve`, { reason: "Board" });
  await api("POST", "/fees/challans/generate", { class_id: classId, section_id: null, period: month, due_date: today, extra_head_ids: [] });
  for (const who of ["A", "B", "C", "D"] as const) challans[who] = (await api("GET", `/fees/students/${students[who]}`)).challans[0];
  await call(r, tokens.accountant, "POST", "/fees/payments", { student_id: students.B, amount_minor: 123456750, method: "cash", idempotency_key: crypto.randomUUID() });
  await call(r, tokens.principal, "POST", `/fees/challans/${challans.D.id}/void`, { reason: "Admitted by mistake" });
  await r.dispose();
});

test.afterAll(async () => {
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
const layout = async (page: Page) =>
  expect(
    await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      small: [...document.querySelectorAll<HTMLElement>("main button,main select,main input:not([type=hidden]),main summary,main a[download]")]
        .filter((el) => el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().height < 43.5)
        .map((el) => el.outerHTML.slice(0, 100)),
    })),
    page.url(),
  ).toEqual({ overflow: 0, small: [] });

/** The text of each page. Needs `pdftotext` (poppler or xpdf; Git for Windows has it). */
async function pages(bytes: Buffer, info: TestInfo): Promise<string[]> {
  expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
  const path = info.outputPath(`${crypto.randomUUID()}.pdf`);
  await writeFile(path, bytes);
  const text = execFileSync("pdftotext", ["-layout", "-enc", "UTF-8", path, "-"], { encoding: "utf8" });
  return text.split("\f").slice(0, -1); // every page ends with a form feed
}
/** Click, take the file the browser saves, and read it. The page stays where it is, with no new tab. */
async function download(page: Page, button: string, info: TestInfo) {
  const url = page.url();
  const tabs = page.context().pages().length;
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 90_000 }), page.getByRole("button", { name: button }).click()]);
  const text = await pages(await readFile(await file.path()), info);
  await expect(main(page).getByRole("link", { name: "Save the PDF" })).toHaveAttribute("download", file.suggestedFilename());
  expect([page.url(), page.context().pages().length]).toEqual([url, tabs]);
  return { name: file.suggestedFilename(), pages: text };
}

test("one challan: open, paid, nothing-to-pay and void all download as one page for the right student", async ({ page }, info) => {
  test.setTimeout(240_000);
  await signIn(page, "accountant");
  for (const [who, says] of [["A", /1,234,567\.50/], ["B", /paid/i], ["C", /nothing|Rs 0/i], ["D", /void/i]] as const) {
    await page.goto(`/admin/fees/challans/${challans[who].id}`);
    const file = await download(page, "Download PDF", info);
    expect(file.name).toBe(`challan-${challans[who].challan_no}.pdf`);
    expect(file.pages, who).toHaveLength(1);
    expect(file.pages[0]).toContain(NAMES[who]);
    expect(file.pages[0]).toContain(challans[who].challan_no);
    expect(file.pages[0]).toMatch(says);
    for (const other of Object.values(NAMES)) if (other !== NAMES[who]) expect(file.pages[0]).not.toContain(other);
    await layout(page);
  }
  // Nothing unpaid and no brother or sister: no button, and the reason. (Checked before next month is billed.)
  await page.goto(`/admin/fees/students/${students.C}`);
  await expect(main(page)).toContainText("No family slip to print");
  await expect(page.getByRole("button", { name: "Family slip (PDF)" })).toHaveCount(0);

  const res = await page.request.get(`/admin/fees/pdf/challan?id=${challans.A.id}`);
  expect([res.status(), res.headers()["content-type"], res.headers()["cache-control"]]).toEqual([200, "application/pdf", "no-store"]);
});

test("class print: from the challan list and after generating; one page each, void left out", async ({ page }, info) => {
  test.setTimeout(240_000);
  await signIn(page, "accountant");
  await page.goto(`/admin/fees?class_id=${classId}&period=${month}`);
  await main(page).locator("summary").filter({ hasText: "Print class challans" }).click();
  await expect(page.getByLabel("Class to print")).toHaveValue(classId);
  await expect(page.getByLabel("Month to print")).toHaveValue(month);
  await layout(page);
  const file = await download(page, "Make the PDF", info);
  expect(file.name).toContain(`challans-${month}`);
  expect(file.pages).toHaveLength(3);
  for (const [i, who] of (["A", "B", "C"] as const).entries()) expect(file.pages[i], `page ${i + 1}`).toContain(NAMES[who]);
  expect(file.pages.join()).not.toContain(NAMES.D);

  // A section with no challans.
  await page.getByLabel("Section to print").selectOption(emptySectionId);
  await expect(main(page).getByRole("link", { name: "Save the PDF" })).toHaveCount(0);
  await page.getByRole("button", { name: "Make the PDF" }).click();
  await expect(main(page).getByRole("alert")).toContainText("Nothing to print");
  await page.getByLabel("Section to print").selectOption(sectionId);
  expect((await download(page, "Make the PDF", info)).pages).toHaveLength(3);

  // Next month, generated on screen.
  const next = new Date(`${month}-15T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  await page.goto("/admin/fees/generate");
  await page.getByRole("combobox", { name: /^Class/ }).selectOption(classId);
  await page.getByRole("textbox", { name: "Month", exact: true }).fill(next.toISOString().slice(0, 7));
  await page.getByLabel("Due date").fill(next.toISOString().slice(0, 10));
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: /^Create challans/ }).click();
  await expect(main(page)).toContainText("Challans created");
  expect((await download(page, "Print class challans", info)).pages).toHaveLength(4);
  await layout(page);
});

test("family slip: brother and sister on one page", async ({ page }, info) => {
  test.setTimeout(180_000);
  await signIn(page, "accountant");
  for (const who of ["A", "B"] as const) {
    await page.goto(`/admin/fees/students/${students[who]}`);
    const file = await download(page, "Family slip (PDF)", info);
    expect(file.pages).toHaveLength(1);
    expect(file.pages[0]).toContain(NAMES.A);
    expect(file.pages[0]).toContain(NAMES.B);
    expect(file.pages[0]).not.toContain(NAMES.C);
    await layout(page);
  }
});

test("waiting, a second tap, refusals, a lost line and a lost sign-in", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "accountant");
  await page.goto(`/admin/fees/challans/${challans.A.id}`);
  const button = page.getByRole("button", { name: "Download PDF" });
  const alert = main(page).getByRole("alert");
  let asked = 0;
  await page.route("**/admin/fees/pdf/**", async (route) => {
    asked++;
    await new Promise((done) => setTimeout(done, 3000));
    await route.fulfill({ status: 503 });
  });
  await button.dblclick();
  const busy = page.getByRole("button", { name: "Making the PDF" });
  await expect(busy).toBeDisabled();
  await expect(main(page)).toContainText("Please stay on this page.");
  await layout(page);
  await expect(alert).toContainText("busy or not available");
  expect(asked).toBe(1);
  await page.unrouteAll();

  for (const [status, text] of [[404, "Nothing to print"], [422, "section by section"], [429, "busy or not available"], [504, "took too long"]] as const) {
    await page.route("**/admin/fees/pdf/**", (route) => route.fulfill({ status }));
    await button.click();
    await expect(alert, String(status)).toContainText(text);
    await expect(button).toBeEnabled();
    await page.unrouteAll();
  }
  await page.route("**/admin/fees/pdf/**", (route) => route.abort("internetdisconnected"));
  await button.click();
  await expect(alert).toContainText("The connection was lost");
  await page.unrouteAll();

  await page.context().clearCookies({ name: /^fss_(at|rt)$/ });
  await button.click();
  await expect(alert).toContainText("You are signed out");
});

test("who gets no file: parent, teacher, other school, bad ids, another website, module off", async ({ page }) => {
  test.setTimeout(180_000);
  const urls = [`/admin/fees/pdf/challan?id=${challans.A.id}`, `/admin/fees/pdf/class?class_id=${classId}&period=${month}`, `/admin/fees/pdf/family?id=${students.A}`];
  const statuses = async () => {
    const all: number[] = [];
    for (const url of urls) {
      const res = await page.request.get(url, { maxRedirects: 0 });
      expect(res.headers()["content-type"] ?? "").not.toContain("pdf");
      all.push(res.status());
    }
    return all;
  };
  for (const [who, password] of [["parent", PW], [TEACHER, TEACHER_PW]] as const) {
    await signIn(page, who, S, password);
    expect(await statuses(), who).toEqual([403, 403, 403]);
  }
  await signIn(page, "admin", "al-noor");
  expect(await statuses(), "another school").toEqual([404, 404, 404]);

  await signIn(page, "admin");
  expect((await page.request.get("/admin/fees/pdf/challan?id=..%2F..%2Fauth%2Fme")).status()).toBe(404);
  expect((await page.request.get(urls[0]!, { headers: { "sec-fetch-site": "cross-site" } })).status()).toBe(403);
  await platform!.set(false);
  try {
    expect(await statuses(), "module off").toEqual([403, 403, 403]);
  } finally {
    await platform!.set(true);
  }
});

test("al-noor read only: a challan downloads in the school's own name", async ({ page, request }, info) => {
  test.setTimeout(180_000);
  const token = (await call(request, null, "POST", "/auth/login", { username: "admin", password: PW }, "al-noor")).access_token;
  const first = ((await call(request, token, "GET", "/fees/challans?page_size=1", undefined, "al-noor")).items as { id: string; student_name: string }[])[0]!;
  await signIn(page, "admin", "al-noor");
  await page.goto(`/admin/fees/challans/${first.id}`);
  const file = await download(page, "Download PDF", info);
  expect(file.pages).toHaveLength(1);
  expect(file.pages[0]).toContain("Al-Noor");
  expect(file.pages[0]).not.toContain("City Grammar");
  await layout(page);
});
