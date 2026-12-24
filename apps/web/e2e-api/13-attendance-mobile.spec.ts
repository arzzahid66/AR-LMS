import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M3 attendance PWA/mobile pass at 4 widths. al-noor is read-only (Save is never pressed there). The teacher
// sheet runs in city-grammar on a reusable 40-student class with long names; its today stays unmarked because
// the only Save tapped is one whose request is dropped.
const SIZES = [[360, 800], [390, 844], [768, 1024], [1280, 800]] as const;
const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const S = "city-grammar";
const TEACHER = "e2e-mobile-teacher";
const TEACHER_PW = "Teacher-att-pass-77!";
const CLASS = "Mobile Att";
const SHOTS = "../../docs/handoffs/screens/m3-attendance-core";
const UUID = /[0-9a-f-]{36}/;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

let section = "";

async function call(request: APIRequestContext, token: string | null, method: string, path: string, data?: unknown) {
  const headers: Record<string, string> = { "X-Tenant": S };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await request.fetch(`${API}/api/v1${path}`, { method, headers, data });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(240_000);
  const request = await playwright.request.newContext();
  const admin = (await call(request, null, "POST", "/auth/login", { username: "admin", password: PW })).access_token as string;
  const api = (method: string, path: string, data?: unknown) => call(request, admin, method, path, data);
  const branch = ((await api("GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;

  let user = ((await api("GET", "/users")) as { id: string; username: string }[]).find((u) => u.username === TEACHER);
  if (!user) {
    const role = ((await api("GET", "/roles")) as { id: string; key: string }[]).find((r) => r.key === "teacher")!.id;
    user = (await api("POST", "/users", { username: TEACHER, temporary_password: "Temp-att-pass-12345" })) as { id: string; username: string };
    await api("POST", `/users/${user.id}/roles`, { role_id: role, branch_id: null });
    const first = (await call(request, null, "POST", "/auth/login", { username: TEACHER, password: "Temp-att-pass-12345" })).access_token;
    await call(request, first, "POST", "/auth/change-password", { current_password: "Temp-att-pass-12345", new_password: TEACHER_PW });
  }
  const staffName = "Mobile Att Teacher";
  const found = (await api("GET", `/students/staff?q=${encodeURIComponent(staffName)}`)).items as { id: string }[];
  const staff = found[0] ?? (await api("POST", "/students/staff", { name: staffName, branch_id: branch, user_id: user.id }));

  type Klass = { id: string; name: string; sections: { id: string; student_count: number }[] };
  const klass: Klass =
    ((await api("GET", "/students/classes")) as Klass[]).find((c) => c.name === CLASS) ??
    (await api("POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch }));
  const existing = klass.sections?.[0];
  section = existing?.id ?? (await api("POST", "/students/sections", { name: "A", class_id: klass.id })).id;
  await api("PUT", `/students/sections/${section}/class-teacher`, { staff_id: staff.id });
  for (let roll = (existing?.student_count ?? 0) + 1; roll <= 40; roll++) {
    const long = roll % 13 === 1;
    await api("POST", "/students", {
      first_name: long ? "Muhammad Abdul Rehman Siddiqui" : `Student${roll}`,
      last_name: long ? "Chaudhry-Qureshi-Nizamuddinpurwala" : "Khan",
      section_id: section,
      roll_no: roll,
      guardians: [{ first_name: "Guardian", relation: "father" }],
    });
  }

  // Past days so the report has a day grid. Today is left alone.
  const today = (await api("GET", "/attendance/sections")).today as string;
  const sheet = (await api("GET", `/attendance/sections/${section}`)).students as { enrollment_id: string }[];
  for (let back = 1; back <= 12; back++) {
    const date = new Date(Date.parse(`${today}T00:00:00Z`) - back * 86_400_000).toISOString().slice(0, 10);
    const records = sheet.map((s, i) => ({ enrollment_id: s.enrollment_id, status: (["P", "A", "L", "LV", "HD"] as const)[(i + back) % 5] }));
    await api("PUT", `/attendance/sections/${section}`, { date, records });
  }
  await request.dispose();
});

async function signIn(page: Page, school: string, username: string, password = PW) {
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

/** Sideways overflow and touch targets under 44px (the report's month label and `summary` included). */
const audit = (page: Page) =>
  page.evaluate(() => {
    const small: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("main a[href],main button,main input:not([type=hidden]),main summary,header a,header button,nav a")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 43.5 || r.width < 43.5) small.push(`${el.tagName} ${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...new Set(small)].slice(0, 8) };
  });

/** Every width: no sideways scroll, targets big enough; on a marking sheet Save is on screen and never ends up over the last row. */
async function check(page: Page, path: string, sheet: boolean, shot?: string) {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(path, { waitUntil: "networkidle" });
    for (const summary of (await page.locator("main summary").all()).slice(0, 2)) await summary.click();
    const where = `${w} ${path.replace(UUID, ":id")}`;
    expect(await audit(page), where).toEqual({ overflow: 0, small: [] });
    if (w === 360 && shot && process.env.SHOTS) await page.screenshot({ path: `${SHOTS}/${shot}.png` });
    if (!sheet) continue;
    const save = page.getByRole("button", { name: /^(Save|No changes)/ });
    await expect(save, where).toBeInViewport({ ratio: 1 });
    const bar = save.locator("..");
    expect((await bar.boundingBox())!.height, `${where} bar height`).toBeLessThanOrEqual(150);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = (await page.locator("main ul > li").last().boundingBox())!;
    expect(last.y + last.height, `${where} last row above bar`).toBeLessThanOrEqual((await bar.boundingBox())!.y + 1);
    if (w === 360 && shot && process.env.SHOTS) await page.screenshot({ path: `${SHOTS}/${shot}-end.png` });
  }
}

test("teacher: my classes and a 40-student sheet; taps survive a dropped save", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, S, TEACHER, TEACHER_PW);
  await check(page, "/teacher", false, "teacher-day");
  await check(page, `/teacher/attendance?section=${section}`, true, "teacher-sheet");

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`/teacher/attendance?section=${section}`, { waitUntil: "networkidle" });
  const rows = page.locator("main ul > li");
  await expect(rows).toHaveCount(40);
  for (const i of [1, 7, 39]) await rows.nth(i).getByRole("button", { name: /^Absent:/ }).click();
  const save = page.getByRole("button", { name: "Save attendance (40)" });
  await expect(save).toBeInViewport({ ratio: 1 });
  // The running count stays next to Save while the teacher is far down the list.
  await expect(save.locator("..").getByText("Absent: 3")).toBeInViewport();
  // An in-app link asks first; staying keeps the taps.
  let asked = "";
  page.once("dialog", (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await page.getByRole("link", { name: "Back to my classes" }).click();
  expect(asked).toContain("not saved yet");
  await expect(page).toHaveURL(/\/teacher\/attendance\?section=/);
  await expect(save.locator("..").getByText("Absent: 3")).toBeVisible();
  await page.route("**/*", (route) => (route.request().method() === "POST" ? route.abort() : route.fallback()));
  await save.click();
  await expect(page.locator("main [role=alert]")).toContainText("Your marks are still on this screen");
  await expect(rows.nth(39).getByRole("button", { name: /^Absent:/ })).toHaveAttribute("aria-pressed", "true");
  await expect(save).toBeEnabled();
  if (process.env.SHOTS) await page.screenshot({ path: `${SHOTS}/teacher-sheet-offline.png` });
});

test("office, al-noor read-only: day view, sheet, report", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "al-noor", "admin");
  await page.goto("/admin/attendance", { waitUntil: "networkidle" });
  const href = (await page.locator("main ul a[href*='/report']").evaluateAll((as) => as.map((a) => a.getAttribute("href")!)))[0]!;
  const id = href.match(UUID)![0];
  await check(page, "/admin/attendance", false, "office-day");
  await check(page, `/admin/attendance/${id}`, true, "office-sheet");
  await check(page, `/admin/attendance/${id}/report`, false, "office-report");
});

test("office report with a 40-student class and long names", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, S, "admin");
  await check(page, `/admin/attendance/${section}/report`, false, "office-report-long-names");
});
