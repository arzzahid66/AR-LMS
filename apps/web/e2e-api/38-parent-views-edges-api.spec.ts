import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

// QA for M5 with a class-batch login, end to end: slip, first sign-in, password change, attendance and fees
// checked against hand-computed figures and the office screens, PDF, switches, an alumni child, an expired
// temporary password, two schools with the same names and phone. Writes in both seed schools and toggles a
// flag, modules and the current session: throwaway database only. QA_PSQL = a psql command.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const OUT = process.env.QA_OUT ?? "";
const A = "al-noor";
const B = "city-grammar";
const RUN = Date.now().toString(36);
const OWN = "Parent-own-pass-77!";
const PHONE = `0355${String(Date.now()).slice(-7)}`;
const URDU = "عائشہ";
const TUITION = 100_050; // paisa a month
const NET = 90_045; // after the 10% discount

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
const admin: Record<string, string> = {};
type Slip = { username: string; password: string };
const slips: Record<string, Slip> = {};
let today = "";
let section = { id: "", cls: "", label: "" };
let ahmed = ""; // the paying child
let second = ""; // Urdu name, later alumni
let classmate = ""; // another family: never visible
let classmateChallan = "";
let secondGuardian = "";
let bAhmed = "";
let voided = "";
let currentChallan = "";
const marks: Record<string, string> = {};

const req = (method: string, school: string, path: string, data?: unknown, token = admin[school]) =>
  api.fetch(`${API}/api/v1${path}`, { method, data, headers: { "X-Tenant": school, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
async function ok(method: string, school: string, path: string, data?: unknown, token = admin[school]) {
  const res = await req(method, school, path, data, token);
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const login = (school: string, username: string, password: string) => req("POST", school, "/auth/login", { username, password }, "");
const tokenOf = async (school: string, user: string, password = OWN) => (await (await login(school, user, password)).json()).access_token as string;
const sql = (statement: string, school = A) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, { input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${school}';\n${statement}` }).toString();
const MINE = "tenant_id = current_setting('app.tenant_id')::uuid";
const setModule = (key: string, on: boolean) => sql(`UPDATE tenant_modules SET enabled = ${on} WHERE module_key = '${key}' AND ${MINE};`);
const setFlag = (on: boolean) =>
  sql(
    on
      ? `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT id, 'parent_portal' FROM tenants WHERE slug = '${A}' ON CONFLICT DO NOTHING;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'parent_portal' AND ${MINE};`,
  );
const money = (minor: number) => `Rs ${String(Math.floor(minor / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${minor % 100 ? `.${String(minor % 100).padStart(2, "0")}` : ""}`;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const addMonths = (month: string, n: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + n, 1)).toISOString().slice(0, 7);
const mainBranch = async (school: string) => ((await ok("GET", school, "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;

async function makeClass(school: string) {
  const name = `Five ${RUN}`;
  const cls = (await ok("POST", school, "/students/classes", { name, level_order: 5, branch_id: await mainBranch(school) })).id as string;
  const id = (await ok("POST", school, "/students/sections", { name: "A", class_id: cls })).id as string;
  return { id, cls, label: `${name} - A` };
}
type Created = { id: string; family: { id: string }; guardians: { id: string }[] };
const newStudent = (school: string, sectionId: string, first: string, extra: Record<string, unknown>) =>
  ok("POST", school, "/students", { first_name: first, last_name: RUN, section_id: sectionId, ...extra }) as Promise<Created>;
const father = { guardians: [{ first_name: "Khan", last_name: RUN, relation: "father", phone: PHONE }] };

type Sheet = { students: { enrollment_id: string; student_id: string }[] };
async function mark(day: string, statusOf: Record<string, string>) {
  const sheet = (await ok("GET", A, `/attendance/sections/${section.id}?date=${day}`)) as Sheet;
  await ok("PUT", A, `/attendance/sections/${section.id}`, { date: day, records: sheet.students.map((s) => ({ enrollment_id: s.enrollment_id, status: statusOf[s.student_id] ?? "P" })) });
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(240_000);
  api = await playwright.request.newContext();
  for (const s of [A, B]) admin[s] = (await (await login(s, "admin", PW)).json()).access_token;
  setFlag(true);
  sql(`INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT id, 'parent_portal' FROM tenants WHERE slug = '${B}' ON CONFLICT DO NOTHING;`, B);

  section = await makeClass(A);
  const first = await newStudent(A, section.id, "Ahmed", father);
  ahmed = first.id;
  second = (await newStudent(A, section.id, URDU, { family_id: first.family.id, guardians: [] })).id;
  await ok("POST", A, `/students/${second}/guardians/${first.guardians[0]!.id}`);
  const mate = await newStudent(A, section.id, "Bilal", { guardians: [{ first_name: "Other", last_name: RUN, relation: "father" }] });
  classmate = mate.id;
  secondGuardian = mate.guardians[0]!.id;

  const bSection = await makeClass(B);
  bAhmed = (await newStudent(B, bSection.id, "Ahmed", father)).id;

  // Attendance: one of each mark on five earlier days and one in the month before; today stays empty.
  today = (await ok("GET", A, `/attendance/sections/${section.id}`)).today;
  const month = today.slice(0, 7);
  let day = addDays(today, -1);
  for (const status of ["P", "A", "L", "LV", "HD", "A"]) {
    marks[day] = status;
    day = addDays(day, -2);
  }
  marks[`${addMonths(month, -1)}-10`] = "A";
  for (const [d, status] of Object.entries(marks)) await mark(d, { [ahmed]: status, [second]: "P" });

  // Fees: 10% discount, three past months, the last of them voided, then this month.
  const head = (await ok("POST", A, "/fees/heads", { name: `Tuition ${RUN}`, frequency: "monthly" })).id;
  await ok("PUT", A, `/fees/structures/${section.cls}`, { items: [{ fee_head_id: head, amount_minor: TUITION }] });
  const asked = await ok("POST", A, "/fees/discounts", { student_id: ahmed, fee_head_id: head, type: "percent", value: 10, first_period: addMonths(month, -3), last_period: month, reason: "office-secret-discount" });
  if (asked.status !== "approved") await ok("POST", A, `/fees/discounts/${asked.id}/approve`, { reason: "office-secret-approval" }, await tokenOf(A, "principal", PW));
  for (const back of [3, 2, 1]) {
    const period = addMonths(month, -back);
    await ok("POST", A, "/fees/challans/generate", { class_id: section.cls, period, due_date: today });
    // The API refuses a due date before the issue date, so the past month is aged in the database.
    sql(`SET session_replication_role = replica;\nUPDATE fee_challans SET issue_date = DATE '${today}' - ${10 * back + 5}, due_date = DATE '${today}' - ${10 * back} WHERE period = '${period}' AND section_id = '${section.id}' AND ${MINE};`);
  }
  const challanOf = async (student: string, period: string) =>
    ((await ok("GET", A, `/fees/students/${student}`)).challans as { id: string; period: string; status: string }[]).find((c) => c.period === period && c.status !== "void")!.id;
  voided = await challanOf(ahmed, addMonths(month, -1));
  await ok("POST", A, `/fees/challans/${voided}/void`, { reason: "office-secret-void" });
  await ok("POST", A, "/fees/challans/generate", { class_id: section.cls, period: month, due_date: addDays(today, 7) });
  currentChallan = await challanOf(ahmed, month);
  classmateChallan = await challanOf(classmate, month);
  // Part payment: 90,045 clears the oldest month, 9,955 goes into the next one. Then a wrong entry, reversed.
  await ok("POST", A, "/fees/payments", { student_id: ahmed, amount_minor: 100_000, method: "cash", idempotency_key: randomUUID() });
  const wrong = await ok("POST", A, "/fees/payments", { student_id: ahmed, amount_minor: 5_000, method: "cash", idempotency_key: randomUUID() });
  await ok("POST", A, `/fees/payments/${wrong.id}/reverse`, { reason: "office-secret-reversal" });
});

test.afterAll(async () => {
  setModule("attendance", true);
  setModule("fees", true);
  setFlag(true);
  await api.dispose();
});

async function signIn(page: Page, school: string, user: string, password: string) {
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(user);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}
async function parentPage(browser: Browser, school = A, key = "a") {
  const page = await (await browser.newContext({ viewport: { width: 360, height: 800 } })).newPage();
  await signIn(page, school, slips[key]!.username, OWN);
  await expect(page).toHaveURL(/\/parent$/);
  return page;
}
async function firstSignIn(page: Page, school: string, key: string) {
  await signIn(page, school, slips[key]!.username, slips[key]!.password);
  await expect(page).toHaveURL(/\/change-password/);
  await page.goto("/parent"); // nothing before the password is changed
  await expect(page).toHaveURL(/\/change-password/);
  await page.getByLabel("Current password").fill(slips[key]!.password);
  await page.getByLabel("New password", { exact: true }).fill(OWN);
  await page.getByLabel("Repeat new password").fill(OWN);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page).toHaveURL(/\/parent$/);
}
async function makeSlips(browser: Browser, school: string, label: string, names: string[]) {
  const page = await (await browser.newContext({ viewport: { width: 360, height: 800 } })).newPage();
  await signIn(page, school, "admin", PW);
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/admin/students/parent-logins");
  await page.getByLabel("Class and section").selectOption({ label });
  await page.getByRole("button", { name: "Show parents" }).click();
  await expect(page).toHaveURL(/section_id=/);
  await page.waitForLoadState("networkidle");
  if (!(await page.getByRole("button", { name: `Make logins (${names.length})` }).isVisible()))
    for (const name of names) await page.locator("main li").filter({ hasText: `${name} ${RUN}` }).getByRole("checkbox").check();
  await page.getByRole("button", { name: `Make logins (${names.length})` }).click();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText(`Done: ${names.length} made, 0 skipped.`)).toBeVisible();
  const made = await page.locator("body > .print-sheet > .slip").evaluateAll((els) => els.map((el) => [el.querySelector("p")!.textContent!, [...el.querySelectorAll(".slip-code")].map((c) => c.textContent!)] as const));
  await page.context().close();
  return Object.fromEntries(made.map(([title, [username, password]]) => [title.replace("Parent app login for ", "").replace(` ${RUN}`, ""), { username: username!, password: password! }])) as Record<string, Slip>;
}
// A streamed page holds its content hidden behind loading.tsx for a moment: measure and shoot the shown page.
const shown = (page: Page) => expect(page.locator("main").getByText("Loading…", { exact: true })).toHaveCount(0);
const noSideScroll = async (page: Page) => (await shown(page), expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true));
const shot = async (page: Page, name: string) => {
  if (OUT) await shown(page).then(() => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }));
};
const childNav = (page: Page) => page.getByRole("navigation", { name: "Choose child" });
const menu = (page: Page, name: string) => page.getByRole("navigation", { name: "Menu" }).locator("visible=true").getByRole("link", { name });
const WORDS: Record<string, string> = { P: "Present", A: "Absent", L: "Late", LV: "Leave", HD: "Half day" };

test("class batch: slips, first sign-in, password change; two schools with one phone are two logins", async ({ browser }) => {
  const a = await makeSlips(browser, A, section.label, ["Khan", "Other"]);
  slips.a = a.Khan!;
  slips.other = a.Other!;
  slips.b = (await makeSlips(browser, B, section.label, ["Khan"])).Khan!;
  expect(slips.a.username).toBe(PHONE);
  expect(slips.b.username).toBe(PHONE);
  expect(slips.b.password).not.toBe(slips.a.password);
  expect((await login(B, PHONE, slips.a.password)).status()).toBe(401);
  for (const [school, key] of [[A, "a"], [B, "b"]] as const) {
    const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
    await firstSignIn(await context.newPage(), school, key);
    await context.close();
  }
  // Each sees only its own school's Ahmed.
  const aToken = await tokenOf(A, PHONE);
  const bToken = await tokenOf(B, PHONE);
  expect(((await ok("GET", A, "/parent/children", undefined, aToken)) as { id: string }[]).map((c) => c.id).sort()).toEqual([ahmed, second].sort());
  expect(((await ok("GET", B, "/parent/children", undefined, bToken)) as { id: string }[]).map((c) => c.id)).toEqual([bAhmed]);
  for (const path of ["fees", "challans", "payments", "attendance", "attendance/today"]) {
    expect((await req("GET", A, `/parent/children/${bAhmed}/${path}`, undefined, aToken)).status(), path).toBe(404);
    // city-grammar has `fees` off: refused before any child is looked up.
    expect((await req("GET", B, `/parent/children/${ahmed}/${path}`, undefined, bToken)).status(), path).toBe(path.startsWith("attendance") ? 404 : 403);
    expect((await req("GET", A, `/parent/children/${classmate}/${path}`, undefined, aToken)).status(), path).toBe(404);
    expect((await req("GET", B, `/parent/children/${ahmed}/${path}`, undefined, aToken)).status(), path).toBe(401);
  }
  expect((await req("GET", A, "/parent/children", undefined, aToken)).headers()["cache-control"]).toBe("no-store");
  for (const challan of [classmateChallan, voided, randomUUID()])
    for (const tail of ["", "/pdf"]) expect((await req("GET", A, `/parent/children/${ahmed}/challans/${challan}${tail}`, undefined, aToken)).status()).toBe(404);
  // Office routes stay closed to a parent.
  for (const path of [`/fees/students/${ahmed}`, `/attendance/sections/${section.id}/report`, `/students/${ahmed}`, `/students/parent-logins?section_id=${section.id}`])
    expect((await req("GET", A, path, undefined, aToken)).status(), path).toBe(403);
});

test("fees by hand: discount, voided month, part payment, reversal; same as the collect page", async ({ browser }) => {
  const month = today.slice(0, 7);
  const due = NET - 9_955 + NET; // two months left: 80,090 overdue and 90,045 not yet due
  const token = await tokenOf(A, PHONE);
  const fees = await ok("GET", A, `/parent/children/${ahmed}/fees`, undefined, token);
  expect(fees).toEqual({ today, due_minor: due, overdue_minor: 80_090, next_due_date: addDays(today, 7) });
  const rows = (await ok("GET", A, `/parent/children/${ahmed}/challans`, undefined, token)).items as Record<string, unknown>[];
  expect(rows.map((c) => [c.period, c.total_minor, c.paid_minor, c.balance_minor, c.status, c.overdue])).toEqual([
    [month, NET, 0, NET, "unpaid", false],
    [addMonths(month, -2), NET, 9_955, 80_090, "partial", true],
    [addMonths(month, -3), NET, NET, 0, "paid", false],
  ]);
  const office = await ok("GET", A, `/fees/students/${ahmed}`);
  expect([office.balance_minor, office.overdue_minor]).toEqual([due, 80_090]);

  const desk = await (await browser.newContext()).newPage();
  await signIn(desk, A, "admin", PW);
  await expect(desk).toHaveURL(/\/home$/);
  await desk.goto(`/admin/fees/students/${ahmed}`);
  await expect(desk.locator("main")).toContainText(money(due));
  await desk.context().close();

  const page = await parentPage(browser);
  await page.goto(`/parent?child=${ahmed}`);
  await expect(page.getByTestId("due-amount")).toHaveText("Rs 1,701.35");
  await expect(page.getByTestId("fees-card")).toContainText("Overdue: Rs 800.90");
  await menu(page, "Fees").click();
  await expect(page.locator("#challans a")).toHaveCount(3);
  const payments = page.getByTestId("payment");
  await expect(payments).toHaveCount(2);
  await expect(payments.filter({ hasText: "Rs 1,000" })).toHaveAttribute("data-reversed", "false");
  await expect(payments.filter({ hasText: "Rs 50" })).toHaveAttribute("data-reversed", "true");
  await shot(page, "38-fees");

  await page.goto(`/parent/fees/${currentChallan}?child=${ahmed}`);
  const lines = page.getByTestId("lines");
  for (const text of ["Rs 1,000.50", "Rs 100.05", "Rs 900.45", "Rs 800.90", "Rs 1,701.35"]) await expect(lines, text).toContainText(text);
  await shot(page, "38-challan");
  expect(await page.content()).not.toContain("office-secret");
  await noSideScroll(page);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download PDF" }).click()]);
  const bytes = await (await import("node:fs/promises")).readFile((await download.path())!);
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  await page.goto(`/parent/fees/${voided}?child=${ahmed}`);
  await expect(page.getByText("Page not found")).toBeVisible();
  await page.context().close();
});

test("attendance by hand: marks, empty days, counts equal the office report, today appears once saved", async ({ browser }) => {
  const month = today.slice(0, 7);
  const token = await tokenOf(A, PHONE);
  const earliest = Object.keys(marks).filter((d) => d < month).map((d) => d.slice(0, 7));
  for (const m of [month, ...new Set(earliest)]) {
    const mine = await ok("GET", A, `/parent/children/${ahmed}/attendance?month=${m}`, undefined, token);
    const report = await ok("GET", A, `/attendance/sections/${section.id}/report?month=${m}`);
    const row = (report.students as { student_id: string; days: Record<string, string>; totals: Record<string, number> }[]).find((s) => s.student_id === ahmed)!;
    const expected = Object.fromEntries(Object.entries(marks).filter(([d]) => d.startsWith(m)));
    expect(mine.days).toEqual(expected);
    expect(row.days).toEqual(expected);
    expect(mine.totals).toEqual(row.totals);
    for (const status of Object.keys(WORDS)) expect(mine.totals[status]).toBe(Object.values(expected).filter((v) => v === status).length);
  }

  const page = await parentPage(browser);
  await page.goto(`/parent?child=${ahmed}`);
  await expect(page.getByTestId("today-card")).toContainText("Not marked yet today.");
  await menu(page, "Attendance").click();
  const calendar = page.getByTestId("calendar");
  const inMonth = Object.entries(marks).filter(([d]) => d.startsWith(month));
  await expect(calendar.getByRole("img", { name: /: (Present|Absent|Late|Leave|Half day)$/ })).toHaveCount(inMonth.length);
  // Days up to today without a mark say so; days still to come say nothing about attendance.
  await expect(calendar.getByRole("img", { name: /: no attendance$/ })).toHaveCount(Number(today.slice(8)) - inMonth.length);
  for (const status of Object.keys(WORDS))
    await expect(page.getByTestId("totals").locator("li").filter({ hasText: new RegExp(`^${status} `) })).toContainText(`: ${inMonth.filter(([, v]) => v === status).length}`);
  await shot(page, "38-attendance");

  await mark(today, { [ahmed]: "A", [second]: "P" });
  await page.goto(`/parent?child=${ahmed}`);
  await expect(page.getByTestId("today-card")).toContainText("Absent");
  await page.context().close();
});

test("several children, a slow tap, an alumni child", async ({ browser }) => {
  const page = await parentPage(browser);
  await expect(childNav(page).getByRole("link")).toHaveCount(2);
  await expect(page.locator("main")).not.toContainText(`Bilal ${RUN}`);
  // A slow answer for the other child: the tap shows at once.
  await page.route(`**/*child=${second}*`, async (route) => {
    await new Promise((r) => setTimeout(r, 2500));
    await route.continue().catch(() => {}); // a prefetch may already be gone
  });
  await page.goto(`/parent?child=${ahmed}`);
  await page.waitForLoadState("networkidle");
  await childNav(page).getByRole("link", { name: URDU }).click();
  await expect(childNav(page).getByRole("status")).toContainText("Loading");
  await expect(page.getByTestId("child-card")).toContainText(URDU);
  await page.unroute(`**/*child=${second}*`);
  await noSideScroll(page);

  await ok("PUT", A, `/students/${second}/status`, { status: "alumni" });
  await page.goto(`/parent?child=${second}`);
  await expect(page.getByTestId("child-card")).toContainText(/alumni/i);
  await expect(page.locator("main")).not.toContainText("Not marked yet");
  await shot(page, "38-alumni");
  await menu(page, "Attendance").click();
  await expect(page.getByTestId("calendar").getByRole("img", { name: /: Present$/ }).first()).toBeVisible();
  await menu(page, "Fees").click();
  await expect(page.locator("#challans a").first()).toBeVisible();
  await noSideScroll(page);
  await page.context().close();
});

test("modules off and the flag off", async ({ browser }) => {
  const token = await tokenOf(A, PHONE);
  const page = await parentPage(browser);
  const codes = async (paths: string[]) => Promise.all(paths.map(async (p) => (await req("GET", A, `/parent/children/${ahmed}/${p}`, undefined, token)).status()));
  const feePaths = ["fees", "challans", "payments", `challans/${currentChallan}`, `challans/${currentChallan}/pdf`];
  const attPaths = ["attendance", "attendance/today"];
  try {
    setModule("attendance", false);
    expect(await codes(attPaths)).toEqual([403, 403]);
    expect(await codes(["fees"])).toEqual([200]);
    await page.goto(`/parent?child=${ahmed}`);
    await expect(page.getByTestId("fees-card")).toBeVisible();
    await expect(page.getByTestId("today-card")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /attendance/i })).toHaveCount(0);
    await page.goto("/parent/attendance");
    await expect(page.getByText("Page not found")).toBeVisible();

    setModule("fees", false);
    expect(await codes([...feePaths, ...attPaths])).toEqual(Array(7).fill(403));
    await page.goto(`/parent?child=${ahmed}`);
    await expect(page.getByTestId("child-card")).toBeVisible();
    await expect(page.getByTestId("fees-card")).toHaveCount(0);
    await noSideScroll(page);
    await shot(page, "38-both-off");

    setModule("attendance", true);
    setModule("fees", true);
    setFlag(false);
    expect(await codes([...feePaths, ...attPaths])).toEqual(Array(7).fill(403));
    expect((await req("GET", A, "/parent/children", undefined, token)).status()).toBe(403);
    await page.goto(`/parent?child=${ahmed}`);
    await expect(page.locator("body")).not.toContainText(`Ahmed ${RUN}`);
    for (const path of ["/parent/fees", "/parent/attendance", `/parent/fees/${currentChallan}?child=${ahmed}`]) {
      await page.goto(path);
      await expect(page.locator("body"), path).not.toContainText(/Rs \d/);
      await expect(page.getByTestId("calendar")).toHaveCount(0);
    }
  } finally {
    setModule("attendance", true);
    setModule("fees", true);
    setFlag(true);
  }
  await page.context().close();
});

test("an expired temporary password is refused, a new slip works, the dead session goes to sign-in", async ({ browser }) => {
  sql(`UPDATE users SET temp_password_expires_at = now() - interval '1 minute' WHERE username = '${slips.other!.username}' AND ${MINE};`);
  const page = await (await browser.newContext({ viewport: { width: 360, height: 800 } })).newPage();
  await signIn(page, A, slips.other!.username, slips.other!.password);
  await expect(page.getByText("This temporary password has expired. Ask the school office for a new one.")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/parent");
  await expect(page).toHaveURL(/\/login/);

  const old = slips.other!;
  slips.other = (await makeSlips(browser, A, section.label, ["Other"])).Other!;
  expect((await login(A, old.username, old.password)).status()).toBe(401);
  await firstSignIn(page, A, "other");
  await expect(page.getByTestId("child-card")).toContainText(`Bilal ${RUN}`);
  await expect(page.locator("main")).not.toContainText(`Ahmed ${RUN}`);

  // The office switches the login off: the open page is signed out on the next tap.
  await ok("POST", A, `/students/guardians/${secondGuardian}/login/disable`);
  await menu(page, "Fees").click();
  await expect(page).toHaveURL(/\/login/);
  await page.context().close();
});

test("office parent logins with no current session says why", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 360, height: 800 } })).newPage();
  await signIn(page, A, "admin", PW);
  await expect(page).toHaveURL(/\/home$/);
  const current = sql(`SELECT id FROM academic_sessions WHERE is_current AND ${MINE};`).trim().split("\n").at(-1)!;
  try {
    sql(`UPDATE academic_sessions SET is_current = false WHERE ${MINE};`);
    for (const path of [`/admin/students/parent-logins?section_id=${section.id}`]) {
      await page.goto(path);
      await expect(page.locator("main")).toContainText("Set a current academic session in School settings first");
      await expect(page.locator("main")).not.toContainText("did not answer");
    }
    await shot(page, "38-no-session");
  } finally {
    sql(`UPDATE academic_sessions SET is_current = true WHERE id = '${current}';`);
  }
  await page.context().close();
});
