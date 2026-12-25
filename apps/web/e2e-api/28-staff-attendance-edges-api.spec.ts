import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Staff attendance, the ways a clerk's morning goes wrong: before joining, no connection, double tap, a
// correction, an expired sign-in, taking the other person's entry, a member who moved or left, and a shift
// changed afterwards. Runs in city-grammar in its own branches (attendance cannot be deleted).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const [ASAD, BUSHRA, NEW] = [`Asad ${RUN}`, `Bushra ${RUN}`, `Newcomer ${RUN}`];

test.describe.configure({ mode: "serial" });

const state = { branch: "", other: "", today: "", yesterday: "", token: "", ids: {} as Record<string, string> };
type Row = { staff_id: string; status: string | null; version: number | null; late_minutes: number | null; note: string | null };

async function api(request: APIRequestContext, method: string, path: string, data?: unknown) {
  const headers: Record<string, string> = { "X-Tenant": S };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await request.fetch(`${API}/api/v1${path}`, { method, headers, data });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
}
const rows = async (request: APIRequestContext) => ((await api(request, "GET", `/attendance/staff/sheet?branch_id=${state.branch}`)) as { staff: Row[] }).staff;
const stored = async (request: APIRequestContext, name: string) => (await rows(request)).find((r) => r.staff_id === state.ids[name])!;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async ({ playwright }) => {
  const request = await playwright.request.newContext();
  state.token = (await api(request, "POST", "/auth/login", { username: "admin", password: PW })).access_token;
  state.branch = (await api(request, "POST", "/branches", { name: `Edges ${RUN}` })).id;
  state.other = (await api(request, "POST", "/branches", { name: `Edges Other ${RUN}` })).id;
  state.today = (await api(request, "GET", `/attendance/staff/sheet?branch_id=${state.branch}`)).today;
  state.yesterday = addDays(state.today, -1);
  for (const name of [ASAD, BUSHRA, NEW]) {
    const staff = await api(request, "POST", "/students/staff", { name, branch_id: state.branch, shift_start: "08:00", shift_end: "14:00", ...(name === NEW ? { joined_on: state.today } : {}) });
    state.ids[name] = staff.id;
  }
  await request.dispose();
});

async function open(page: Page, date?: string) {
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await page.goto(`/admin/attendance/staff?branch_id=${state.branch}${date ? `&date=${date}` : ""}`);
}

const mark = (page: Page, status: string, name: string) => page.getByRole("button", { name: `${status}: ${name}` });
const row = (page: Page, name: string) => page.getByTestId("staff-row").filter({ hasText: name });
const saved = (page: Page) => expect(page.getByRole("status")).toContainText("Attendance saved.");

test("someone who joins today is not on yesterday's sheet", async ({ page }) => {
  await open(page, state.yesterday);
  await expect(page.getByTestId("staff-row")).toHaveCount(2);
  await expect(page.getByText(NEW)).toHaveCount(0);
  await page.goto(`/admin/attendance/staff?branch_id=${state.branch}`);
  await expect(page.getByTestId("staff-row")).toHaveCount(3);
});

test("no connection keeps the marks; a double tap saves once; then a correction", async ({ page, context, request }) => {
  await open(page);
  await page.getByRole("button", { name: "All present" }).click();
  await row(page, ASAD).getByRole("button", { name: "Times and note" }).click();
  await row(page, ASAD).getByLabel("Check-in").fill("08:10");
  await context.setOffline(true);
  await page.getByRole("button", { name: "Save changes (3)" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("Your marks are still on this screen");
  await expect(page.getByRole("status")).toContainText("Unsaved changes: 3");
  await expect(row(page, ASAD).getByLabel("Check-in")).toHaveValue("08:10");
  expect((await rows(request)).filter((r) => r.status)).toHaveLength(0);

  await context.setOffline(false);
  await page.getByRole("button", { name: "Save changes (3)" }).dblclick();
  await saved(page);
  expect((await rows(request)).map((r) => r.version)).toEqual([1, 1, 1]);
  expect((await stored(request, ASAD)).late_minutes).toBe(10);

  await mark(page, "Absent", BUSHRA).click();
  await page.getByRole("button", { name: "Save changes (1)" }).click();
  await saved(page);
  expect(await stored(request, BUSHRA)).toMatchObject({ status: "A", version: 2 });
  expect((await stored(request, ASAD)).version).toBe(1); // untouched rows are not rewritten
});

test("the short sign-in ran out while the sheet was open: the save still works or keeps the marks", async ({ page, context, request }) => {
  await open(page);
  await mark(page, "Leave", BUSHRA).click();
  await context.clearCookies({ name: "fss_at" });
  await page.getByRole("button", { name: "Save changes (1)" }).click();
  await saved(page);
  expect((await stored(request, BUSHRA)).status).toBe("LV");
});

test("signed out completely while the sheet was open: nothing is saved and sign-in is shown", async ({ page, context, request }) => {
  await open(page);
  await mark(page, "Half day", BUSHRA).click();
  await context.clearCookies({ name: /fss_(at|rt)/ });
  await page.getByRole("button", { name: "Save changes (1)" }).click();
  await expect(page).toHaveURL(/\/login/);
  expect((await stored(request, BUSHRA)).status).toBe("LV");
});

test("saved by someone else: taking their entry drops mine", async ({ page, request }) => {
  await open(page);
  await mark(page, "Half day", BUSHRA).click();
  const theirs = await stored(request, BUSHRA);
  await api(request, "PUT", "/attendance/staff/sheet", { branch_id: state.branch, date: state.today, records: [{ staff_id: theirs.staff_id, status: "P", note: "came at noon", version: theirs.version }] });
  await page.getByRole("button", { name: "Save changes (1)" }).click();
  const conflict = page.getByRole("group", { name: `Saved by someone else: ${BUSHRA}` });
  await conflict.getByRole("button", { name: "Use saved entry" }).click();
  await expect(mark(page, "Present", BUSHRA)).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, BUSHRA)).toContainText("came at noon");
  await expect(page.getByRole("button", { name: "No changes to save" })).toBeDisabled();
});

test("moved, left and a new shift: today's records stay as they were", async ({ page, request }) => {
  await api(request, "PATCH", `/students/staff/${state.ids[ASAD]}`, { shift_start: "09:00", shift_end: "15:00" });
  await api(request, "PATCH", `/students/staff/${state.ids[BUSHRA]}`, { branch_id: state.other });
  await api(request, "PATCH", `/students/staff/${state.ids[NEW]}`, { status: "inactive" });
  await open(page);
  await expect(page.getByTestId("staff-row")).toHaveCount(3);
  await expect(row(page, ASAD)).toContainText("Shift 08:00 to 14:00");
  await expect(row(page, ASAD)).toContainText("10 min late");
  await page.goto(`/admin/attendance/staff?branch_id=${state.other}`);
  await expect(page.getByText(BUSHRA)).toHaveCount(0); // today is already recorded at the old branch
  // the day before: the person who left was never marked, so is not listed; the mover now belongs elsewhere
  await page.goto(`/admin/attendance/staff?branch_id=${state.branch}&date=${state.yesterday}`);
  await expect(page.getByTestId("staff-row")).toHaveCount(1);
  await expect(row(page, ASAD)).toContainText("Shift 09:00 to 15:00"); // a day not yet recorded uses the new shift
});
