import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M3 staff attendance: the office marks a branch's staff on a phone, two people save the same sheet, a past
// day is corrected with a reason, the month report and CSV, shift times, and who may not see or change it.
// Runs in city-grammar in its own branch with its own staff (attendance cannot be deleted).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const BRANCH = `Staff ${RUN}`;
const TEACHER = `e2e-sta-t-${RUN}`;
const VIEWER = `e2e-sta-v-${RUN}`;
const NEW_PW = "Staff-att-pass-77!";
const [ALI, BINA, CYRA] = [`Ali ${RUN}`, `Bina ${RUN}`, `Cyra ${RUN}`];

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

const state = { branch: "", today: "", yesterday: "", token: "", ids: {} as Record<string, string> };

async function call(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown) {
  const headers: Record<string, string> = { "X-Tenant": S };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await request.fetch(`${API}/api/v1${path}`, { method, headers, data });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async ({ playwright }) => {
  const request = await playwright.request.newContext();
  state.token = (await call(request, null, "POST", "/auth/login", { username: "admin", password: PW })).access_token as string;
  const api = (method: string, path: string, data?: unknown) => call(request, state.token, method, path, data);

  const now = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
  const sessions = (await api("GET", "/academic-sessions")) as { is_current: boolean; starts_on: string; ends_on: string }[];
  const current = sessions.find((s) => s.is_current);
  if (!current || addDays(now, -1) < current.starts_on || now > current.ends_on) {
    await api("POST", "/academic-sessions", { name: `E2E staff ${RUN}`, starts_on: addDays(now, -90), ends_on: addDays(now, 270), is_current: true });
  }
  state.branch = (await api("POST", "/branches", { name: BRANCH })).id;
  for (const [name, shift] of [[ALI, true], [BINA, true], [CYRA, false]] as const) {
    const staff = await api("POST", "/students/staff", { name, branch_id: state.branch, ...(shift ? { shift_start: "08:00", shift_end: "14:00" } : {}) });
    state.ids[name] = staff.id;
  }

  const roles = (await api("GET", "/roles")) as { id: string; key: string }[];
  const viewerRole = (await api("POST", "/roles", { key: `sv_${RUN}`, name: `Staff viewer ${RUN}`, permissions: ["staff.view", "branches.view"] })).id;
  for (const [username, role_id] of [[TEACHER, roles.find((r) => r.key === "teacher")!.id], [VIEWER, viewerRole]] as const) {
    const user = await api("POST", "/users", { username, temporary_password: "Temp-sta-pass-12345" });
    await api("POST", `/users/${user.id}/roles`, { role_id, branch_id: null });
    const first = (await call(request, null, "POST", "/auth/login", { username, password: "Temp-sta-pass-12345" })).access_token;
    await call(request, first, "POST", "/auth/change-password", { current_password: "Temp-sta-pass-12345", new_password: NEW_PW });
  }
  state.today = (await api("GET", `/attendance/staff/sheet?branch_id=${state.branch}`)).today;
  state.yesterday = addDays(state.today, -1);
  await request.dispose();
});

async function signIn(page: Page, username: string, password = PW) {
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

const noHScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const main = (page: Page) => page.locator("main");
const mark = (page: Page, status: string, name: string) => page.getByRole("button", { name: `${status}: ${name}` });
const row = (page: Page, name: string) => page.getByTestId("staff-row").filter({ hasText: name });
const status = (page: Page) => page.getByRole("status");
const sheetUrl = (date?: string) => `/admin/attendance/staff?branch_id=${state.branch}${date ? `&date=${date}` : ""}`;

test("office marks today: all present, one exception, times and the late suggestion", async ({ page }) => {
  await signIn(page, "admin");
  await main(page).getByRole("link", { name: "Attendance" }).click();
  await main(page).getByRole("link", { name: "Staff", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/attendance\/staff$/);
  await page.getByLabel("Branch").selectOption({ label: BRANCH });
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page.getByTestId("staff-row")).toHaveCount(3);
  await expect(page.getByLabel("Branch").locator("option:checked")).toHaveText(BRANCH);
  await expect(status(page)).toContainText("Not marked: 3");
  await expect(page.getByRole("button", { name: "No changes to save" })).toBeDisabled();
  await expect(page.getByLabel("Reason for changing a past day")).toHaveCount(0);

  await page.getByRole("button", { name: "All present" }).click();
  await mark(page, "Absent", CYRA).click();
  await row(page, ALI).getByRole("button", { name: "Times and note" }).click();
  await row(page, ALI).getByLabel("Check-in").fill("08:20");
  await expect(row(page, ALI)).toContainText("Checked in 20 min after the shift start.");
  await expect(mark(page, "Present", ALI)).toHaveAttribute("aria-pressed", "true"); // only a suggestion
  await row(page, ALI).getByRole("button", { name: "Mark late" }).click();
  await expect(mark(page, "Late", ALI)).toHaveAttribute("aria-pressed", "true");
  await row(page, ALI).getByLabel("Check-out").fill("07:00");
  await page.getByRole("button", { name: "Save changes (3)" }).click();
  await expect(main(page).getByRole("alert")).toContainText(`Check-out is before check-in for ${ALI}.`);
  await row(page, ALI).getByLabel("Check-out").fill("14:05");
  await row(page, ALI).getByLabel("Note (optional)").fill("Bus");
  await expect(status(page)).toContainText("Unsaved changes: 3");
  expect(await noHScroll(page)).toBe(true);
  await page.getByRole("button", { name: "Save changes (3)" }).click();
  await expect(status(page)).toContainText("Attendance saved.");

  await page.reload();
  await expect(row(page, ALI)).toContainText("08:20 to 14:05 · 20 min late · worked 5 h 45 min · Bus");
  await expect(row(page, ALI)).toContainText("Marked by");
  await expect(mark(page, "Absent", CYRA)).toHaveAttribute("aria-pressed", "true");

  // Leaving with something typed asks first.
  await mark(page, "Half day", BINA).click();
  page.once("dialog", (d) => void d.dismiss());
  await main(page).getByRole("link", { name: "Monthly report" }).click();
  await expect(status(page)).toContainText("Unsaved changes: 1");
});

test("someone else saved first: nothing is lost, and the office chooses", async ({ page, request }) => {
  await signIn(page, "admin");
  await page.goto(sheetUrl());
  await mark(page, "Leave", BINA).click();
  await row(page, BINA).getByRole("button", { name: "Times and note" }).click();
  await row(page, BINA).getByLabel("Note (optional)").fill("wedding");
  await mark(page, "Half day", CYRA).click();

  const sheet = (await call(request, state.token, "GET", `/attendance/staff/sheet?branch_id=${state.branch}`)) as { staff: { staff_id: string; version: number }[] };
  const bina = sheet.staff.find((s) => s.staff_id === state.ids[BINA])!;
  await call(request, state.token, "PUT", "/attendance/staff/sheet", { branch_id: state.branch, date: state.today, records: [{ staff_id: bina.staff_id, status: "A", version: bina.version }] });

  await page.getByRole("button", { name: "Save changes (2)" }).click();
  await expect(main(page).getByRole("alert")).toContainText("Someone else saved this sheet first, so nothing of yours was saved.");
  const conflict = page.getByRole("group", { name: `Saved by someone else: ${BINA}` });
  await expect(conflict).toBeInViewport(); // brought on screen, however long the list is
  await expect(conflict).toContainText("Absent");
  await expect(mark(page, "Leave", BINA)).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, BINA).getByLabel("Note (optional)")).toHaveValue("wedding");
  await expect(mark(page, "Half day", CYRA)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Save changes (2)" })).toBeDisabled();
  await page.setViewportSize({ width: 360, height: 640 });
  expect(await noHScroll(page)).toBe(true);

  await conflict.getByRole("button", { name: "Keep my entry" }).click();
  await page.getByRole("button", { name: "Save changes (2)" }).click();
  await expect(status(page)).toContainText("Attendance saved.");
  await page.reload();
  await expect(mark(page, "Leave", BINA)).toHaveAttribute("aria-pressed", "true");
  await expect(mark(page, "Half day", CYRA)).toHaveAttribute("aria-pressed", "true");
});

test("a past day needs a reason", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto(sheetUrl());
  await page.getByLabel("Date").fill(state.yesterday);
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page).toHaveURL(new RegExp(`date=${state.yesterday}`));
  await expect(status(page)).toContainText("Not marked: 3");
  await page.getByRole("button", { name: "All present" }).click();
  await page.getByRole("button", { name: "Save changes (3)" }).click();
  await expect(main(page).getByRole("alert")).toContainText("Give a reason to change a past day.");
  await expect(page.getByLabel("Reason for changing a past day")).toBeFocused();
  await page.getByLabel("Reason for changing a past day").fill("Register was filled late");
  await page.getByRole("button", { name: "Save changes (3)" }).click();
  await expect(status(page)).toContainText("Attendance saved.");
  await page.reload();
  await expect(mark(page, "Present", CYRA)).toHaveAttribute("aria-pressed", "true");
});

test("monthly report, CSV download and one person's month", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto(`/admin/attendance/staff/report?branch_id=${state.branch}&month=${state.today.slice(0, 7)}`);
  const ali = page.getByTestId("staff-report-row").filter({ hasText: ALI });
  await expect(ali).toContainText("Late: 1");
  await expect(ali).toContainText("Total late: 20 min");
  await expect(ali).toContainText("Marked by");
  await ali.getByText("Day by day").click();
  await expect(ali.getByRole("listitem").last()).toHaveAttribute("aria-label", /: Late$/);
  expect(await noHScroll(page)).toBe(true);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download CSV" }).click()]);
  expect(download.suggestedFilename()).toBe(`staff-attendance-${state.today.slice(0, 7)}.csv`);
  const csv = await readFile(await download.path(), "utf8");
  expect(csv).toContain("Late minutes");
  expect(csv).toContain(ALI);

  await ali.getByRole("link", { name: "Month in detail" }).click();
  await expect(page.getByRole("heading", { name: ALI })).toBeVisible();
  const today = page.getByTestId("staff-day").first();
  await expect(today).toContainText("08:20 to 14:05");
  await expect(today).toContainText("Shift 08:00 to 14:00");
  await expect(today).toContainText("Marked by");
  expect(await noHScroll(page)).toBe(true);
  await page.getByRole("link", { name: "Back to the monthly report" }).click();
  await expect(page.getByLabel("Branch").locator("option:checked")).toHaveText(BRANCH);
});

test("shift times on the staff form", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto(`/admin/staff?q=${encodeURIComponent(CYRA)}`);
  await main(page).locator("summary").click();
  await page.getByLabel("Shift starts (optional)").fill("09:00");
  await page.getByLabel("Shift ends (optional)").fill("08:00");
  await page.getByRole("button", { name: "Save shift times" }).click();
  await expect(main(page).getByText("The shift must end after it starts")).toBeVisible();
  await page.getByLabel("Shift ends (optional)").fill("15:00");
  await page.getByRole("button", { name: "Save shift times" }).click();
  await expect(main(page).getByText("Shift 09:00 to 15:00")).toBeVisible();
  await expect(page.getByLabel("Shift starts (optional)")).toHaveValue("09:00"); // not the old value again
  await expect(page.getByLabel("Shift ends (optional)")).toHaveValue("15:00");
  expect(await noHScroll(page)).toBe(true);

  await page.goto("/admin/staff/new");
  await page.getByLabel("Full name").fill(`Dua ${RUN}`);
  await page.getByLabel("Branch").selectOption({ label: BRANCH });
  await page.getByLabel("Shift starts (optional)").fill("07:30");
  await page.getByRole("button", { name: "Add staff member" }).click();
  await expect(page).toHaveURL(/\/admin\/staff$/);
  await page.goto(`/admin/staff?q=${encodeURIComponent(`Dua ${RUN}`)}`);
  await expect(main(page).getByText("Shift 07:30 to ?")).toBeVisible();
});

test("saved after the day ended: the reason box appears and nothing typed is lost", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto(sheetUrl());
  await mark(page, "Present", `Dua ${RUN}`).click(); // added by the shift test, not marked yet
  // Stand in for midnight: what the page sends as today reaches the server as a day that is over.
  await page.route("**/admin/attendance/staff**", async (route) => {
    const body = route.request().postData();
    if (route.request().method() !== "POST" || !body) return route.continue();
    await route.continue({ postData: body.replace(state.today, addDays(state.today, -2)) });
  });
  await expect(page.getByLabel("Reason for changing a past day")).toHaveCount(0);
  await page.getByRole("button", { name: "Save changes (1)" }).click();
  await expect(main(page).getByRole("alert")).toContainText("Give a reason to change a past day.");
  await expect(mark(page, "Present", `Dua ${RUN}`)).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Reason for changing a past day").fill("Saved after midnight");
  await page.getByRole("button", { name: "Save changes (1)" }).click();
  await expect(status(page)).toContainText("Attendance saved.");
});

test("a teacher has no menu entry and no page", async ({ page }) => {
  await signIn(page, TEACHER, NEW_PW);
  await expect(page.getByRole("link", { name: "Staff attendance" })).toHaveCount(0);
  for (const path of ["/admin/attendance/staff", "/admin/attendance/staff/report", `/admin/attendance/staff/${state.ids[ALI]}`]) {
    await page.goto(path);
    await expect(main(page).getByRole("alert"), path).toContainText("No access");
    await expect(page.getByText(ALI), path).toHaveCount(0);
  }
  await page.goto(`/admin/attendance/staff/report/download?branch_id=${state.branch}`);
  await expect(main(page).getByRole("alert")).toContainText("No access");
});

test("staff.view without staff.manage is read-only", async ({ page }) => {
  await signIn(page, VIEWER, NEW_PW);
  await page.goto(sheetUrl()); // the sheet, reached directly
  await expect(main(page).getByText("You can see this sheet but not change it.")).toBeVisible();
  await expect(main(page).getByRole("listitem").filter({ hasText: ALI })).toContainText("Late");
  await expect(mark(page, "Present", ALI)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "All present" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Staff attendance" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Students", exact: true })).toHaveCount(0);
  await main(page).getByRole("link", { name: "Monthly report" }).click();
  await expect(page.getByTestId("staff-report-row").filter({ hasText: ALI })).toBeVisible();
  await page.goto(`/admin/staff?q=${encodeURIComponent(ALI)}`);
  await expect(main(page).getByText("Shift 08:00 to 14:00")).toBeVisible();
  await expect(main(page).locator("summary")).toHaveCount(0);
});
