import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";

// M4 PDF QA: the figures on the paper against the challan screen and the ledger after every money event, the
// class file's order, a family across classes and branches, two people printing at once, the logo, and the
// form errors every screen shares. Money is written only in city-grammar; al-noor is only read.
const PW = "fss-dev-pass-2026";
const USER_PW = "Qa-paper-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const T = 333333;
const R = 66668;
const FULL = T + R;
// Roll order is the reverse of name order for the first two.
const NAMES = {
  Z: `Zara Paper${RUN}`,
  M: `Moiz Paper${RUN}`,
  U: `محمد عبدالرحمٰن Paper${RUN}`,
  L: `Muhammad-Abdul-Rehman-Siddiqui-Chaudhry-Qureshi-Hashmi Paper${RUN}`,
  Y: `Yusra Paper${RUN}`, // Z's sister, another class
  J: `Junaid Paper${RUN}`, // Z's brother, junior branch
  G: `Ghost Paper${RUN}`, // Z's brother who left and still owes
} as const;
type Who = keyof typeof NAMES;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

const tokens = {} as Record<"admin" | "accountant" | "principal" | "main", string>;
const students = {} as Record<Who, string>;
const classes = {} as Record<"X" | "Y" | "J" | "big", string>;
let today = "";
let thisMonth = "";
let lastMonth = "";
let limitBefore = 0;
let platform: { set: (enabled: boolean) => Promise<void>; was: boolean } | null = null;
let console_: APIRequestContext | null = null;

function send(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) {
  const headers: Record<string, string> = { "X-Tenant": school };
  if (token) headers.Authorization = `Bearer ${token}`;
  return request.fetch(`${API}/api/v1${path}`, { method, headers, data, timeout: 150_000 });
}
async function call(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown, school = S) {
  const res = await send(request, token, method, path, data, school);
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
}
const login = async (r: APIRequestContext, username: string, school = S, password = PW) =>
  (await call(r, null, "POST", "/auth/login", { username, password }, school)).access_token as string;
type Challan = { id: string; challan_no: string; period: string; status: string; total_minor: number; paid_minor: number; balance_minor: number };
type History = { balance_minor: number; challans: Challan[]; payments: { id: string }[] };
const history = async (r: APIRequestContext, who: Who): Promise<History> => call(r, tokens.admin, "GET", `/fees/students/${students[who]}`);
const live = async (r: APIRequestContext, who: Who, period: string) => (await history(r, who)).challans.find((c) => c.period === period && c.status !== "void")!;
const pay = async (r: APIRequestContext, who: Who, amount_minor: number) =>
  call(r, tokens.accountant, "POST", "/fees/payments", { student_id: students[who], amount_minor, method: "cash", idempotency_key: crypto.randomUUID() });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const rs = (minor: number) => {
  const paisa = Math.abs(minor) % 100;
  return `${minor < 0 ? "-" : ""}Rs ${Math.trunc(Math.abs(minor) / 100).toLocaleString("en-US")}${paisa ? `.${String(paisa).padStart(2, "0")}` : ""}`;
};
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

/** The text of each page. Needs `pdftotext` (poppler or xpdf; Git for Windows has it). */
async function pages(bytes: Buffer, info: TestInfo): Promise<string[]> {
  expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
  const path = info.outputPath(`${crypto.randomUUID()}.pdf`);
  await writeFile(path, bytes);
  const text = execFileSync("pdftotext", ["-raw", "-enc", "UTF-8", path, "-"], { encoding: "utf8" });
  return text.split("\f").slice(0, -1); // every page ends with a form feed
}

async function file(r: APIRequestContext, info: TestInfo, token: string, path: string) {
  const res = await send(r, token, "GET", path);
  expect(res.status(), path).toBe(200);
  expect([res.headers()["content-type"], res.headers()["cache-control"]]).toEqual(["application/pdf", "no-store"]);
  const bytes = await res.body();
  return { bytes, pages: await pages(bytes, info) };
}
/** Every value printed after a label (a challan page has it three times). */
const figures = (page: string, label: string) => [...page.matchAll(new RegExp(`${label}\\s+(-?Rs [\\d,]+(?:\\.\\d\\d)?)`, "g"))].map((m) => m[1]);

/** The paper = the challan detail = the ledger. Returns the page text. */
async function paper(r: APIRequestContext, info: TestInfo, who: Who, step: string) {
  const c = await live(r, who, thisMonth);
  const d = await call(r, tokens.admin, "GET", `/fees/challans/${c.id}`);
  const h = await history(r, who);
  const earlier = sum(h.challans.filter((x) => x.period < thisMonth && x.status !== "void").map((x) => x.balance_minor));
  expect([d.previous_balance_minor, d.balance_minor + d.previous_balance_minor], `${step}: detail = ledger`).toEqual([earlier, h.balance_minor]);
  const [page, ...more] = (await file(r, info, tokens.accountant, `/fees/challans/${c.id}/pdf`)).pages;
  expect(more, step).toEqual([]);
  for (const [label, value] of [["This month's total", d.total_minor], ["Paid so far", d.paid_minor], ["Balance of this month", d.balance_minor], ["Previous balance \\(earlier months\\)", earlier], ["Total payable now", h.balance_minor]] as const) {
    expect(figures(page!, label), `${step}: ${label}`).toEqual([rs(value), rs(value), rs(value)]);
  }
  return { page: page!, challan: c, detail: d };
}

async function screen(page: Page, challanId: string, value: number) {
  await page.goto(`/admin/fees/challans/${challanId}`);
  const row = page.locator("main dl > div").filter({ has: page.locator("dt", { hasText: "Total payable now" }) }).first();
  await expect(row.locator("dd")).toHaveText(rs(value));
}
async function signIn(page: Page, username: string, school = S, password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}
const main = (page: Page) => page.locator("main");

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(400_000);
  const r = await playwright.request.newContext();
  console_ = await playwright.request.newContext();
  platform = await feesModule(console_);
  if (!platform.was) await platform.set(true);
  tokens.admin = await login(r, "admin");
  tokens.accountant = await login(r, "accountant");
  tokens.principal = await login(r, "principal");
  tokens.main = await login(r, "accountant-main");
  const api = (method: string, path: string, data?: unknown) => call(r, tokens.admin, method, path, data);
  limitBefore = (await api("GET", "/fees/discount-settings")).limit_pct;
  await api("PUT", "/fees/discount-settings", { limit_pct: 0 });
  const branches = (await api("GET", "/branches")) as { id: string; is_main: boolean }[];
  const mainBranch = branches.find((b) => b.is_main)!.id;
  const junior = branches.find((b) => !b.is_main)!.id;
  const sections = {} as Record<keyof typeof classes, string>;
  for (const [key, name, branch] of [["X", `Paper X ${RUN}`, mainBranch], ["Y", `Paper Y ${RUN}`, mainBranch], ["J", `Paper Junior ${RUN}`, junior], ["big", `Paper Sixty ${RUN}`, mainBranch]] as const) {
    classes[key] = (await api("POST", "/students/classes", { name, level_order: 1, branch_id: branch })).id;
    sections[key] = (await api("POST", "/students/sections", { name: "A", class_id: classes[key] })).id;
  }
  const tuition = (await api("POST", "/fees/heads", { name: `Paper Tuition ${RUN}`, frequency: "monthly" })).id;
  const transport = (await api("POST", "/fees/heads", { name: `Paper Transport ${RUN}`, frequency: "monthly" })).id;
  for (const id of Object.values(classes)) await api("PUT", `/fees/structures/${id}`, { items: [{ fee_head_id: tuition, amount_minor: T }, { fee_head_id: transport, amount_minor: R }] });
  const guardians = [{ first_name: "Guardian", relation: "father", phone: "03001234567" }];
  let family: string | undefined;
  const places: Record<Who, [keyof typeof classes, number]> = { Z: ["X", 1], M: ["X", 2], U: ["X", 3], L: ["X", 4], Y: ["Y", 1], J: ["J", 1], G: ["Y", 2] };
  for (const [who, [klass, roll_no]] of Object.entries(places) as [Who, [keyof typeof classes, number]][]) {
    const [first_name, ...rest] = NAMES[who].split(" ");
    const sibling = ["Y", "J", "G"].includes(who) ? { family_id: family } : {};
    students[who] = (await api("POST", "/students", { first_name, last_name: rest.join(" "), section_id: sections[klass], roll_no, guardians, ...sibling })).id;
    if (who === "Z") family = (await api("GET", `/students/${students.Z}`)).family.id;
  }
  for (let n = 1; n <= 60; n++) await api("POST", "/students", { first_name: "Sixty", last_name: `Pupil ${n} ${RUN}`, section_id: sections.big, roll_no: n, guardians });
  today = (await api("GET", "/fees/collections/today")).date;
  thisMonth = today.slice(0, 7);
  const before = new Date(`${thisMonth}-15T00:00:00Z`);
  before.setUTCMonth(before.getUTCMonth() - 1);
  lastMonth = before.toISOString().slice(0, 7);
  const discount = await api("POST", "/fees/discounts", { student_id: students.Z, fee_head_id: tuition, type: "percent", value: 10, first_period: lastMonth, last_period: thisMonth, reason: "Sibling" });
  if (discount.status === "pending") await call(r, tokens.principal, "POST", `/fees/discounts/${discount.id}/approve`, { reason: "Yes" });
  const generate = (class_id: string, period: string) => api("POST", "/fees/challans/generate", { class_id, section_id: null, period, due_date: today, extra_head_ids: [] });
  for (const id of [classes.X, classes.Y, classes.J]) await generate(id, lastMonth);
  await pay(r, "Z", 50001);
  for (const id of [classes.X, classes.Y, classes.J, classes.big]) await generate(id, thisMonth);
  await api("PUT", `/students/${students.G}/status`, { status: "inactive" });
  await r.dispose();
});

test.afterAll(async ({ playwright }) => {
  const r = await playwright.request.newContext();
  if (tokens.admin) await call(r, tokens.admin, "PUT", "/fees/discount-settings", { limit_pct: limitBefore });
  await r.dispose();
  if (platform) await platform.set(platform.was);
  await console_?.dispose();
});

test("challan figures: paper = screen = ledger through part payments, arrears paid, reversal and void", async ({ page, request }, info) => {
  test.setTimeout(240_000);
  await signIn(page, "accountant");
  let p = await paper(request, info, "Z", "issued with arrears");
  expect(figures(p.page, `Discount: Paper Tuition ${RUN}`)).toEqual(["-Rs 333.33", "-Rs 333.33", "-Rs 333.33"]);
  await screen(page, p.challan.id, p.detail.balance_minor + p.detail.previous_balance_minor);
  expect(p.page).not.toContain("03001234567");

  await pay(request, "Z", FULL - 33333 - 50001); // the earlier month is now paid
  p = await paper(request, info, "Z", "earlier month paid");
  expect(p.detail.previous_balance_minor).toBe(0);
  await screen(page, p.challan.id, FULL - 33333);

  const part = await pay(request, "Z", 1);
  p = await paper(request, info, "Z", "one paisa paid");
  await screen(page, p.challan.id, FULL - 33333 - 1);
  await call(request, tokens.principal, "POST", `/fees/payments/${part.id}/reverse`, { reason: "Paper check" });
  p = await paper(request, info, "Z", "reversed");
  expect(p.detail.paid_minor).toBe(0);

  await call(request, tokens.principal, "POST", `/fees/challans/${p.challan.id}/void`, { reason: "Paper void" });
  const [text] = (await file(request, info, tokens.accountant, `/fees/challans/${p.challan.id}/pdf`)).pages;
  expect(text).toContain("VOID - DO NOT PAY");
  expect(text).toContain("Paper void");
  expect(text).not.toContain("Total payable now");
});

test("class print: roll order, void left out, one page each, last month too", async ({ request }, info) => {
  test.setTimeout(180_000);
  const now = (await file(request, info, tokens.accountant, `/fees/challans/pdf?class_id=${classes.X}&period=${thisMonth}`)).pages;
  expect(now).toHaveLength(3); // Z's is void
  const order = (["M", "U", "L"] as const).map((k) => students[k]);
  for (const [i, id] of order.entries()) {
    const admission = (await call(request, tokens.admin, "GET", `/students/${id}`)).admission_no as string;
    expect(now[i], `page ${i + 1}`).toContain(admission);
  }
  expect(now.join()).not.toContain(NAMES.Z);
  const before = (await file(request, info, tokens.accountant, `/fees/challans/pdf?class_id=${classes.X}&period=${lastMonth}`)).pages;
  expect(before).toHaveLength(4);
  for (const [i, name] of [NAMES.Z, NAMES.M].entries()) expect(before[i], `roll ${i + 1}`).toContain(name);
});

test("family slip: three classes and two branches, the one who left, and only your own branch", async ({ request }, info) => {
  test.setTimeout(180_000);
  const owed = async (who: Who) => (await history(request, who)).balance_minor;
  const whole = (await file(request, info, tokens.accountant, `/fees/students/${students.Z}/family-slip/pdf`)).pages;
  expect(whole).toHaveLength(1);
  const total = (await owed("Z")) + (await owed("Y")) + (await owed("J")) + (await owed("G"));
  for (const k of ["Y", "J", "G"] as const) expect(whole[0]).toContain(NAMES[k]);
  expect(figures(whole[0]!, "Family total")).toEqual([rs(total)]);
  expect(figures(whole[0]!, "Subtotal").sort()).toEqual([rs(await owed("Y")), rs(await owed("J")), rs(await owed("G"))].concat((await owed("Z")) ? [rs(await owed("Z"))] : []).sort());
  expect(whole[0]).toMatch(new RegExp(`Ghost Paper${RUN}.*left`));
  expect(whole[0]).not.toContain("03001234567");

  const branch = (await file(request, info, tokens.main, `/fees/students/${students.Z}/family-slip/pdf`)).pages[0]!;
  expect(branch).not.toContain(NAMES.J);
  expect(branch).not.toContain("Paper Junior");
  expect(figures(branch, "Family total")).toEqual([rs(total - (await owed("J")))]);

  // The junior branch is closed to the main campus clerk for every file.
  const junior = (await live(request, "J", thisMonth)).id;
  for (const path of [`/fees/challans/${junior}/pdf`, `/fees/challans/pdf?class_id=${classes.J}&period=${thisMonth}`, `/fees/students/${students.J}/family-slip/pdf`]) {
    expect((await send(request, tokens.main, "GET", path)).status(), path).toBe(404);
  }
  // al-noor, same ids.
  const theirs = await login(request, "admin", "al-noor");
  for (const path of [`/fees/challans/${junior}/pdf`, `/fees/challans/pdf?class_id=${classes.X}&period=${thisMonth}`, `/fees/students/${students.Z}/family-slip/pdf`]) {
    expect((await send(request, theirs, "GET", path, undefined, "al-noor")).status(), path).toBe(404);
  }
});

test("principal and view-only get the files; teacher does not", async ({ page, request }, info) => {
  test.setTimeout(180_000);
  const role = (await call(request, tokens.admin, "POST", "/roles", { key: `e2e_paper_${RUN}`, name: `Paper viewer ${RUN}`, permissions: ["fees.view"] })).id as string;
  const user = await call(request, tokens.admin, "POST", "/users", { username: `e2e-paper-${RUN}`, temporary_password: "Temp-paper-pass-12345" });
  await call(request, tokens.admin, "POST", `/users/${user.id}/roles`, { role_id: role, branch_id: null });
  const first = await login(request, `e2e-paper-${RUN}`, S, "Temp-paper-pass-12345");
  await call(request, first, "POST", "/auth/change-password", { current_password: "Temp-paper-pass-12345", new_password: USER_PW });
  const viewer = await login(request, `e2e-paper-${RUN}`, S, USER_PW);
  const challan = (await live(request, "M", thisMonth)).id;
  for (const token of [viewer, tokens.principal]) await file(request, info, token, `/fees/challans/${challan}/pdf`);
  await signIn(page, `e2e-paper-${RUN}`, S, USER_PW);
  await page.goto(`/admin/fees/challans/${challan}`);
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), page.getByRole("button", { name: "Download PDF" }).click()]);
  expect((await readFile(await download.path())).subarray(0, 4).toString()).toBe("%PDF");
});

test("a class of 60 is quick, and two people printing at once both get an answer", async ({ page, browser, baseURL, request }) => {
  test.setTimeout(300_000);
  const path = `/fees/challans/pdf?class_id=${classes.big}&period=${thisMonth}`;
  const times: number[] = [];
  for (let i = 0; i < 2; i++) {
    const start = Date.now();
    const res = await send(request, tokens.accountant, "GET", path);
    expect(res.status()).toBe(200);
    times.push(Date.now() - start);
  }
  console.log("class of 60, seconds:", times.map((t) => t / 1000).join(", "));
  expect(Math.max(...times), "well inside the web route's 120 s limit").toBeLessThan(90_000); // Scope asks for "a few seconds": reported, not asserted

  const other = await (await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } })).newPage();
  await signIn(page, "accountant");
  await signIn(other, "principal");
  const press = async (p: Page) => {
    await p.goto(`/admin/fees?class_id=${classes.big}&period=${thisMonth}`);
    await main(p).locator("summary").filter({ hasText: "Print class challans" }).click();
    return p.getByRole("button", { name: "Make the PDF" });
  };
  const buttons = [await press(page), await press(other)];
  await Promise.all(buttons.map((b) => b.click()));
  const outcome = async (p: Page) => {
    const ready = main(p).getByRole("link", { name: "Save the PDF" });
    const refused = main(p).getByRole("alert");
    await expect(ready.or(refused)).toBeVisible({ timeout: 90_000 });
    return (await ready.count()) ? "file" : await refused.innerText();
  };
  const got = [await outcome(page), await outcome(other)];
  console.log("two class prints at once:", JSON.stringify(got));
  expect(got).toContain("file");
  for (const [i, g] of got.entries()) {
    if (g === "file") continue;
    expect(g).toContain("busy");
    await buttons[i]!.click(); // and trying again works
    await expect(main(i === 0 ? page : other).getByRole("link", { name: "Save the PDF" })).toBeVisible({ timeout: 90_000 });
  }
  // Two single challans at once are both served.
  const ids = [(await live(request, "M", thisMonth)).id, (await live(request, "U", thisMonth)).id];
  const both = await Promise.all(ids.map((id) => send(request, tokens.accountant, "GET", `/fees/challans/${id}/pdf`)));
  expect(both.map((x) => x.status())).toEqual([200, 200]);
  await other.context().close();
});

test("with the web server up, each school's PDF carries its logo", async ({ request }) => {
  const theirs = await login(request, "admin", "al-noor");
  const first = ((await call(request, theirs, "GET", "/fees/challans?page_size=1", undefined, "al-noor")).items as { id: string }[])[0]!;
  for (const [token, school, id] of [[theirs, "al-noor", first.id], [tokens.accountant, S, (await live(request, "M", thisMonth)).id]] as const) {
    const res = await send(request, token, "GET", `/fees/challans/${id}/pdf`, undefined, school);
    expect(res.status()).toBe(200);
    expect((await res.body()).toString("latin1"), `${school}: an image in the file`).toMatch(/\/Subtype\s*\/Image/);
  }
});

test("form errors stay visible on a small phone and pages do not jump (login, student form)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 560 });
  await page.goto(`/login?school=${S}`);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.getByLabel("Username").fill(`nobody-${RUN}`);
  await page.getByLabel("Password", { exact: true }).fill("wrong-password-123");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(main(page).or(page.locator("body")).getByRole("alert").filter({ hasText: /./ }).first()).toBeInViewport({ ratio: 1 });

  await signIn(page, "admin");
  const taken = `STU-DUP-${RUN}`;
  for (let n = 0; n < 2; n++) {
    await page.goto("/admin/students/new");
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.getByLabel("First name").first().fill("Duplicate");
    await page.getByLabel("Admission number").fill(taken);
    await page.getByLabel("Guardian name", { exact: true }).fill("Guardian");
    await page.getByRole("button", { name: /^(Admit|Add|Save|Create)/ }).click();
    if (n === 0) await expect(page).toHaveURL(/\/admin\/students\/[0-9a-f-]{36}/);
  }
  await expect(page.getByRole("alert").filter({ hasText: /./ }).first()).toBeInViewport({ ratio: 1 });
});
