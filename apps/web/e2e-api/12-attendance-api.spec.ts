import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M3 attendance: a class teacher marks today on a phone and corrects it, the office sees it, corrects a past
// day and reads the monthly report, and the teacher cannot reach another section.
// Runs in city-grammar with its own class, teacher and students, so al-noor's demo day stays unmarked
// (attendance cannot be deleted).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const S = "city-grammar";
const RUN = Date.now().toString(36);
const TEACHER = `e2e-att-${RUN}`;
const TEACHER_PW = "Teacher-att-pass-77!";
const CLASS = `Att ${RUN}`;
const MINE = `${CLASS} - A`;
const OTHER = `${CLASS} - B`;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

const state = { mine: "", other: "", today: "", yesterday: "" };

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
  const admin = (await call(request, null, "POST", "/auth/login", { username: "admin", password: PW })).access_token as string;
  const api = (method: string, path: string, data?: unknown) => call(request, admin, method, path, data);

  const now = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
  const sessions = (await api("GET", "/academic-sessions")) as { is_current: boolean; starts_on: string; ends_on: string }[];
  const current = sessions.find((s) => s.is_current);
  if (!current || now < current.starts_on || now > current.ends_on) {
    await api("POST", "/academic-sessions", { name: `E2E attendance ${RUN}`, starts_on: addDays(now, -90), ends_on: addDays(now, 270), is_current: true });
  }

  const branch = ((await api("GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;
  const role = ((await api("GET", "/roles")) as { id: string; key: string }[]).find((r) => r.key === "teacher")!.id;
  const user = await api("POST", "/users", { username: TEACHER, temporary_password: "Temp-att-pass-12345" });
  await api("POST", `/users/${user.id}/roles`, { role_id: role, branch_id: null });
  const first = (await call(request, null, "POST", "/auth/login", { username: TEACHER, password: "Temp-att-pass-12345" })).access_token;
  await call(request, first, "POST", "/auth/change-password", { current_password: "Temp-att-pass-12345", new_password: TEACHER_PW });
  const staff = await api("POST", "/students/staff", { name: `Teacher ${RUN}`, branch_id: branch, user_id: user.id });

  const klass = await api("POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch });
  state.mine = (await api("POST", "/students/sections", { name: "A", class_id: klass.id })).id;
  state.other = (await api("POST", "/students/sections", { name: "B", class_id: klass.id })).id;
  await api("PUT", `/students/sections/${state.mine}/class-teacher`, { staff_id: staff.id });
  for (const [i, first_name] of ["Aliya", "Bilal", "Careem"].entries()) {
    await api("POST", "/students", { first_name, last_name: RUN, section_id: state.mine, roll_no: i + 1, guardians: [{ first_name: "Guardian", relation: "father" }] });
  }
  state.today = (await api("GET", "/attendance/sections")).today;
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
const mark = (page: Page, status: string, name: string) => page.getByRole("button", { name: `${status}: ${name} ${RUN}` });

test("teacher marks today and corrects it the same day", async ({ page }) => {
  await signIn(page, TEACHER, TEACHER_PW);
  await main(page).getByRole("link", { name: "Attendance" }).click();
  await expect(page).toHaveURL(/\/teacher$/);
  const card = main(page).getByRole("link", { name: new RegExp(MINE) });
  await expect(card).toContainText("3 students");
  await expect(card).toContainText("Not marked");

  await card.click();
  await expect(page.getByRole("status")).toContainText("Not saved yet");
  for (const name of ["Aliya", "Bilal", "Careem"]) await expect(mark(page, "Present", name)).toHaveAttribute("aria-pressed", "true");
  await mark(page, "Absent", "Bilal").click();
  await expect(main(page).getByText("Absent: 1")).toBeVisible();
  expect(await noHScroll(page)).toBe(true);
  await page.getByRole("button", { name: "Save attendance (3)" }).click();
  await expect(page.getByRole("status")).toContainText("Attendance saved.");
  await expect(page.getByRole("button", { name: "No changes to save" })).toBeDisabled();

  await page.reload();
  await expect(mark(page, "Absent", "Bilal")).toHaveAttribute("aria-pressed", "true");
  await mark(page, "Late", "Bilal").click();
  await expect(page.getByRole("status")).toContainText("Unsaved changes: 1");
  await page.getByRole("button", { name: "Save changes (1)" }).click();
  await expect(page.getByRole("status")).toContainText("Attendance saved.");
  await page.reload();
  await expect(mark(page, "Late", "Bilal")).toHaveAttribute("aria-pressed", "true");

  await page.goto("/teacher");
  await expect(card).toContainText("Present: 2");
  await expect(card).toContainText("Late: 1");
});

test("teacher cannot see other sections", async ({ page }) => {
  await signIn(page, TEACHER, TEACHER_PW);
  await page.goto("/teacher");
  await expect(main(page).getByRole("link", { name: new RegExp(MINE) })).toBeVisible();
  await expect(main(page).getByText(OTHER)).toHaveCount(0);
  await expect(main(page).getByRole("listitem")).toHaveCount(1);
  for (const path of [`/teacher/attendance?section=${state.other}`, `/admin/attendance/${state.other}`, `/admin/attendance/${state.other}/report`]) {
    await page.goto(path);
    await expect(page.getByText("Page not found"), path).toBeVisible();
  }
});

test("office sees the day, then corrects a past day", async ({ page }) => {
  await signIn(page, "admin");
  await main(page).getByRole("link", { name: "Attendance" }).click();
  await expect(page).toHaveURL(/\/admin\/attendance$/);
  await expect(page.getByLabel("Date")).toHaveValue(state.today);
  await expect(main(page).getByRole("link", { name: new RegExp(`^${MINE}`) })).toContainText("Late: 1");
  const empty = main(page).getByRole("link", { name: new RegExp(`^${OTHER}`) });
  await expect(empty).toContainText("Not marked");
  await expect(empty).not.toContainText("Absent");
  expect(await noHScroll(page)).toBe(true);

  await page.getByLabel("Date").fill(state.yesterday);
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page).toHaveURL(new RegExp(`date=${state.yesterday}`));
  await main(page).getByRole("link", { name: new RegExp(`^${MINE}`) }).click();
  await expect(page.getByRole("status")).toContainText("Not saved yet");
  await mark(page, "Half day", "Careem").click();
  await page.getByRole("button", { name: "Save attendance (3)" }).click();
  await expect(page.getByRole("status")).toContainText("Attendance saved.");
  await mark(page, "Leave", "Aliya").click();
  await page.getByRole("button", { name: "Save changes (1)" }).click();
  await expect(page.getByRole("status")).toContainText("Attendance saved.");
  await page.reload();
  await expect(mark(page, "Leave", "Aliya")).toHaveAttribute("aria-pressed", "true");
  await expect(mark(page, "Half day", "Careem")).toHaveAttribute("aria-pressed", "true");
  expect(await noHScroll(page)).toBe(true);
});

test("office reads the monthly report; a future date is explained", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto(`/admin/attendance/${state.mine}/report?month=${state.today.slice(0, 7)}`);
  await expect(page.getByRole("heading", { name: MINE })).toBeVisible();
  const bilal = main(page).locator("li", { hasText: `Bilal ${RUN}` }).first();
  await expect(bilal).toContainText("Late: 1");
  await bilal.getByText("Day by day").click();
  await expect(bilal.getByRole("listitem").last()).toHaveAttribute("aria-label", /: Late$/);
  expect(await noHScroll(page)).toBe(true);

  // A section with nobody marked and nobody enrolled: no statuses invented.
  await page.goto(`/admin/attendance/${state.other}/report`);
  await expect(page.getByText("No attendance has been marked in this month.")).toBeVisible();

  await page.goto(`/admin/attendance?date=${addDays(state.today, 2)}`);
  await expect(page.getByText("That date is in the future.")).toBeVisible();
  await page.getByRole("link", { name: "Go to today" }).click();
  await expect(page.getByLabel("Date")).toHaveValue(state.today);
});
