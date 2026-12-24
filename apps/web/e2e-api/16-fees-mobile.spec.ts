import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { manyMatches } from "./many-matches";

// M4 fees PWA/mobile pass at 4 widths. al-noor is read-only. Money is written only in city-grammar, on a reusable
// class with long names and a Rs 1,234,567.50 fee; the payment taken here is reversed so the next run starts equal.
const SIZES = [[360, 800], [390, 844], [768, 1024], [1280, 800]] as const;
const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const S = "city-grammar";
const CLASS = "Mobile Fees";
const HEAD = "Mobile Tuition and Annual Development Charges";
const FIRST = "Muhammad Abdul Rehman Siddiqui";
const LAST = "Chaudhry-Qureshi-Nizamuddinpurwala";
const REFERENCE = "HBL-TRANSFER-00012345678901234567890123456789";
const BIG = "Rs 1,234,567.50";
const SHOTS = "../../docs/handoffs/screens/m4-fees-core";

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

let student = "";
let challan = "";
let receiptPath = "";
let restoreFees: (() => Promise<void>) | null = null;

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

type Payment = { id: string; amount_minor: number; reverses_payment_id: string | null; reversed_by_receipt_no: string | null };

/** Put every payment of the long-name student back, so the whole fee is due again. */
async function reverseAll(request: APIRequestContext) {
  const principal = await login(request, "principal");
  const fees = await call(request, principal, "GET", `/fees/students/${student}`);
  for (const p of fees.payments as Payment[]) {
    if (p.reverses_payment_id || p.reversed_by_receipt_no) continue;
    await call(request, principal, "POST", `/fees/payments/${p.id}/reverse`, { reason: "Mobile layout check" });
  }
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(120_000);
  const r = await playwright.request.newContext();
  restoreFees = await feesOn(r);
  const admin = await login(r, "admin");
  const api = (method: string, path: string, data?: unknown) => call(r, admin, method, path, data);
  const branch = ((await api("GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;
  type Klass = { id: string; name: string; sections: { id: string; student_count: number }[] };
  const klass: Klass =
    ((await api("GET", "/students/classes")) as Klass[]).find((c) => c.name === CLASS) ??
    (await api("POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch }));
  const existing = klass.sections?.[0];
  const section = existing?.id ?? (await api("POST", "/students/sections", { name: "A", class_id: klass.id })).id;
  if (!existing?.student_count) {
    await api("POST", "/students", { first_name: FIRST, last_name: LAST, section_id: section, roll_no: 1, guardians: [{ first_name: "Guardian", relation: "father" }] });
  }
  type Head = { id: string; name: string };
  const head: Head = ((await api("GET", "/fees/heads")) as Head[]).find((h) => h.name === HEAD) ?? (await api("POST", "/fees/heads", { name: HEAD, frequency: "monthly", kind: "primary" }));
  await api("PUT", `/fees/structures/${klass.id}`, { items: [{ fee_head_id: head.id, amount_minor: 123456750 }] });
  const today = (await api("GET", "/fees/collections/today")).date as string;
  await api("POST", "/fees/challans/generate", { class_id: klass.id, section_id: null, period: today.slice(0, 7), due_date: today, extra_head_ids: [] });
  student = ((await api("GET", `/fees/students?q=${encodeURIComponent(LAST)}`)) as { student_id: string; class_name: string | null }[]).find((s) => s.class_name === CLASS)!.student_id;
  await reverseAll(r);
  challan = ((await api("GET", `/fees/students/${student}`)).challans as { id: string; status: string }[]).find((c) => c.status !== "void")!.id;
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
  await expect(page).toHaveURL(/\/home$/);
}

/** Sideways scroll, targets under 44px, and amounts that are split over two lines or cut off. */
const audit = (page: Page) =>
  page.evaluate(() => {
    const small: string[] = [];
    const targets = "main a[href],main button,main input:not([type=hidden]):not([type=checkbox]),main select,main summary,main label:has(input[type=checkbox]),header a,header button,nav a";
    for (const el of document.querySelectorAll<HTMLElement>(targets)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 43.5 || r.width < 43.5) small.push(`${el.tagName} ${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    const money: string[] = [];
    const walker = document.createTreeWalker(document.querySelector("main")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const m of (node.textContent ?? "").matchAll(/-?Rs\s[\d,]+(\.\d\d)?/g)) {
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const rects = [...range.getClientRects()];
        if (!rects.length) continue;
        if (new Set(rects.map((x) => Math.round(x.top))).size > 1) money.push(`wraps: ${m[0]}`);
        if (rects.some((x) => x.right > document.documentElement.clientWidth)) money.push(`cut: ${m[0]}`);
      }
    }
    return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...new Set(small)].slice(0, 8), money };
  });
const fine = { overflow: 0, small: [], money: [] };

/** Every width, with the page's collapsed sections open. */
async function check(page: Page, path: string, shot?: string) {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(path, { waitUntil: "networkidle" });
    for (const summary of (await page.locator("main summary").all()).slice(0, 3)) await summary.click();
    expect.soft(await audit(page), `${w} ${path.replace(/[0-9a-f-]{36}/, ":id")}`).toEqual(fine);
    if (w === 360 && shot) await snap(page, shot);
  }
  await page.setViewportSize({ width: 360, height: 800 });
}
/** The current screen as it is (a form step that has no address of its own). */
async function checkHere(page: Page, where: string) {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    expect.soft(await audit(page), `${w} ${where}`).toEqual(fine);
  }
  await page.setViewportSize({ width: 360, height: 800 });
}
const snap = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

test("counter: find, amount, confirm, receipt, print", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "accountant");
  await check(page, `/admin/fees/collect?q=${encodeURIComponent(LAST)}`, "collect-find");
  await page.getByRole("main").getByRole("link", { name: new RegExp(LAST) }).filter({ hasText: CLASS }).click();
  const amount = page.getByLabel("Amount received (Rs)");
  await expect(amount).toHaveAttribute("inputmode", "decimal");
  await check(page, `/admin/fees/collect?student=${student}`, "collect-amount");
  await page.getByRole("button", { name: "Full", exact: true }).click();
  await expect(amount).toHaveValue("1234567.50");
  expect(await amount.evaluate((el: HTMLInputElement) => el.scrollWidth - el.clientWidth), "typed amount cut off").toBeLessThanOrEqual(0);
  await page.getByLabel("Paid by").selectOption("bank");
  await page.getByLabel("Reference").fill(REFERENCE);
  await page.getByRole("button", { name: "Check payment" }).click();

  const confirm = page.getByRole("button", { name: /^Save payment of/ });
  await confirm.scrollIntoViewIfNeeded();
  await expect(confirm).toBeInViewport({ ratio: 1 });
  for (const label of ["Balance now", "Will remain"]) await expect(page.getByText(label)).toBeInViewport();
  await snap(page, "collect-confirm");
  await checkHere(page, "collect confirm");
  await confirm.click();

  await expect(page).toHaveURL(/\/admin\/fees\/receipts\//);
  receiptPath = new URL(page.url()).pathname;
  const receipt = page.getByRole("article", { name: "Fee receipt" });
  await expect(receipt).toContainText(BIG);
  await check(page, receiptPath, "receipt");

  await page.emulateMedia({ media: "print" });
  for (const hidden of [page.locator("header").first(), page.locator("aside"), page.getByRole("navigation").first(), page.getByRole("button", { name: "Print receipt" }), page.getByRole("link", { name: "Collect another fee" })]) {
    await expect(hidden).toBeHidden();
  }
  const pdf = (await page.pdf({ format: "A4" })).toString("latin1");
  expect(pdf.match(/\/Type\s*\/Page(?!s)/g)?.length, "printed pages").toBe(1);
  await page.emulateMedia({ media: "screen" });
});

test("receipt with reverse, history, challan, lists, reversal", async ({ page, request }) => {
  test.setTimeout(240_000);
  await signIn(page, "principal");
  await check(page, receiptPath);
  // The destructive button is set apart from the everyday ones.
  const next = (await page.getByRole("link", { name: "Collect another fee" }).boundingBox())!;
  const reverse = page.getByRole("button", { name: "Reverse payment" });
  expect((await reverse.boundingBox())!.y - (next.y + next.height), "gap above Reverse").toBeGreaterThanOrEqual(24);
  await reverse.click();
  await checkHere(page, "reverse form");

  await check(page, `/admin/fees/students/${student}`, "student-history");
  await check(page, `/admin/fees/challans/${challan}`);
  await reverseAll(request);
  await check(page, receiptPath, "receipt-reversed");
  await check(page, `/admin/fees/students/${student}`);
  await check(page, `/admin/fees/challans/${challan}`, "challan");
  await page.getByRole("button", { name: "Void challan" }).click(); // opened only, never confirmed
  await checkHere(page, "void form");
});

test("overview, setup, generate preview", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "accountant");
  await check(page, `/admin/fees?q=${encodeURIComponent(LAST)}`, "overview");
  await check(page, "/admin/fees/setup", "setup");
  await page.locator("main summary").filter({ hasText: CLASS }).click();
  await expect(page.getByRole("form", { name: `Fees of ${CLASS}` }).getByRole("textbox").first()).toHaveAttribute("inputmode", "decimal");
  await checkHere(page, "class fees open");
  await check(page, "/admin/fees/generate");
  await page.getByRole("combobox", { name: /^Class/ }).selectOption({ label: CLASS });
  await page.getByLabel("Due date").fill(new Date().toISOString().slice(0, 10));
  await page.getByRole("textbox", { name: "Month", exact: true }).fill("2027-03"); // preview only
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("heading", { name: "Check before creating" })).toBeVisible();
  await page.locator("main summary").click();
  await checkHere(page, "generate preview");
  await snap(page, "generate-preview");
});

test("al-noor read-only: overview, defaulters, role editor", async ({ page, request }) => {
  test.setTimeout(180_000);
  const token = await login(request, "admin", "al-noor");
  const roles = (await call(request, token, "GET", "/roles", undefined, "al-noor")) as { id: string; key: string }[];
  await signIn(page, "admin", "al-noor");
  await check(page, "/admin/fees");
  await check(page, "/admin/fees/defaulters", "defaulters");
  await check(page, `/admin/settings/roles/${roles.find((r) => r.key === "accountant")!.id}`, "role-reverse");
  await expect(page.getByRole("checkbox", { name: "Fees: Reverse" })).toBeVisible();
});

// Demo fixes: what a cashier reads after Save must be on screen on a small phone, also on a slow or dead line.
const SMALL = { width: 360, height: 640 };
const seen = async (...items: Locator[]) => {
  for (const item of items) await expect.soft(item).toBeInViewport({ ratio: 1 });
};

test("small phone: refused, lost and slow saves say so without scrolling", async ({ page, context, request }) => {
  test.setTimeout(180_000);
  await reverseAll(request);
  const admin = await login(request, "admin");
  const elsewhere = (amount_minor: number) =>
    call(request, admin, "POST", "/fees/payments", { student_id: student, amount_minor, method: "cash", idempotency_key: crypto.randomUUID() });
  await signIn(page, "accountant");
  const url = `/admin/fees/collect?student=${student}`;
  const save = page.getByRole("button", { name: /^Save payment of/ });
  const notice = page.locator("main").getByRole("alert");
  const toCheckScreen = async (amount: string) => {
    await page.setViewportSize(SMALL);
    await page.goto(url);
    await page.getByLabel("Amount received (Rs)").fill(amount);
    await page.getByRole("button", { name: "Check payment" }).click();
    await expect(save).toBeVisible();
  };

  // Someone else took part of it: the form comes back with the reason and the other receipt.
  await toCheckScreen("1234567.50");
  await elsewhere(100000);
  await save.click();
  await expect(notice).toContainText("Another payment was recorded");
  await seen(notice);
  await snap(page, "../m4-demo-fixes/refused-other");
  await checkHere(page, "refused notice");

  // No connection at all: the attempt is kept, its card and the check button are on screen.
  await toCheckScreen("500");
  await context.setOffline(true);
  await save.click();
  const pending = page.getByRole("region", { name: "A payment has no answer yet" });
  const again = page.getByRole("button", { name: "Check or save this payment" });
  await page.setViewportSize(SMALL);
  await expect(notice).toContainText("we do not know if it was saved");
  const forget = page.getByRole("button", { name: "Already collected another way, forget it" });
  await expect(pending).toContainText("Today's payments could not be loaded");
  await expect(forget).toBeEnabled();
  await seen(notice, again, forget);
  await snap(page, "../m4-demo-fixes/no-answer");
  await context.setOffline(false);
  await page.reload();
  await page.setViewportSize(SMALL);
  await expect(forget).toBeEnabled();
  await expect(pending).toContainText(/Tried on \d/);
  await seen(again, forget);
  await snap(page, "../m4-demo-fixes/no-answer-reload");
  await checkHere(page, "no answer after reload");

  // Slow line: the button says it is working and cannot be pressed twice.
  await page.setViewportSize(SMALL);
  await page.route("**/*", async (route) => {
    if (route.request().method() === "POST") await new Promise((done) => setTimeout(done, 3000));
    await route.fallback();
  });
  await again.click();
  const busy = pending.getByRole("button", { name: "Saving..." }).or(pending.getByRole("button", { name: "Saving…" }));
  await expect(busy).toBeDisabled();
  await seen(busy);
  await expect(page).toHaveURL(/\/receipts\//);
  await page.unrouteAll();

  // Everything taken meanwhile: nothing left to collect, still the reason on screen.
  await toCheckScreen("500");
  const left = ((await call(request, admin, "GET", `/fees/students/${student}`)) as { balance_minor: number }).balance_minor;
  await elsewhere(left);
  await save.click();
  await expect(notice).toContainText("Another payment was recorded");
  await seen(notice);
  await check(page, url, "../m4-demo-fixes/paid-today");

  // A search with more than 20 matches.
  const q = await manyMatches((method, path, data) => call(request, admin, method, path, data));
  await check(page, `/admin/fees/collect?q=${q}`);
  await expect(page.locator("main").getByRole("status")).toContainText("More than 20 matches");
  await reverseAll(request);
});

// Seed names are short and a challan cannot be issued already overdue, so long names are put into the page.
test("al-noor read-only: defaulters with a full phone as a call link, long names", async ({ page }) => {
  await signIn(page, "admin", "al-noor");
  await page.goto("/admin/fees/defaulters");
  const rows = page.locator("main li").filter({ has: page.locator('a[href^="tel:"]') });
  const tel = rows.first().locator('a[href^="tel:"]');
  await expect(tel).not.toContainText("*");
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await rows.first().evaluate(
      (li, [name, guardian]) => {
        li.querySelector("a")!.textContent = name!;
        li.querySelector('a[href^="tel:"]')!.parentElement!.firstChild!.textContent = guardian!;
      },
      [`${FIRST} ${LAST}`, `Muhammad Ghulam Mustafa ${LAST}`],
    );
    expect((await tel.boundingBox())!.height, `tel ${w}`).toBeGreaterThanOrEqual(43.5);
    expect.soft(await audit(page), `${w} defaulters, long names`).toEqual(fine);
    if (w === 360) await snap(page, "../m4-demo-fixes/defaulters");
  }
});
