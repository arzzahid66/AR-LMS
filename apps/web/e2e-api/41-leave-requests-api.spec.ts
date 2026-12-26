import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M3: leave requests at 360px: parent asks and withdraws, teacher and office decide, the sheet shows it.
// Turns the flag on and off and adds people to al-noor: throwaway database only. QA_PSQL = a psql command.
// SHOTS_DIR = screenshots.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const OWN = "Parent-own-pass-77!";
const SHOTS = process.env.SHOTS_DIR;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 150_000 });

let api: APIRequestContext;
let admin = "";
let today = "";
let section = "";
const kids = { asker: { id: "", name: "" }, second: { id: "", name: "" }, other: { id: "", name: "" }, staff: { id: "", name: "" } };
const users = { parent: `lv-p-${RUN}`, teacher: `lv-t-${RUN}`, viewer: `lv-v-${RUN}` };

async function call(method: string, path: string, data?: unknown, token = admin) {
  const res = await api.fetch(`${API}/api/v1${path}`, { method, data, headers: { "X-Tenant": S, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const token = async (username: string, password = OWN) => (await call("POST", "/auth/login", { username, password }, "")).access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const flag = (on: boolean) =>
  sql(
    on
      ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'leave_requests' ON CONFLICT DO NOTHING;"
      : "DELETE FROM feature_flag_tenants WHERE flag_key = 'leave_requests' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  );
const day = (from: number) => new Date(Date.parse(`${today}T00:00:00Z`) + from * 86_400_000).toISOString().slice(0, 10);

async function staffUser(username: string, roleId: string) {
  const user = await call("POST", "/users", { username, temporary_password: "Temp-leave-pass-12345" });
  await call("POST", `/users/${user.id}/roles`, { role_id: roleId, branch_id: null });
  await call("POST", "/auth/change-password", { current_password: "Temp-leave-pass-12345", new_password: OWN }, await token(username, "Temp-leave-pass-12345"));
  return user.id as string;
}
const askApi = async (child: string, from: number, to: number, reason: string) =>
  call("POST", `/parent/children/${child}/leave-requests`, { from_date: day(from), to_date: day(to), reason }, await token(users.parent));
const requestsOf = async (child: string) => (await call("GET", `/parent/children/${child}/leave-requests`, undefined, await token(users.parent))).items;

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin", PW);
  sql("UPDATE feature_flags SET stage = 'pilot' WHERE key = 'leave_requests' AND stage = 'off';");
  flag(true);
  sql("DELETE FROM student_leave_requests WHERE tenant_id = current_setting('app.tenant_id')::uuid;");
  today = (await call("GET", "/attendance/sections")).today;
  const branch = (await call("GET", "/branches")).find((b: { is_main: boolean }) => b.is_main).id;
  const klass = await call("POST", "/students/classes", { name: `Leave ${RUN}`, level_order: 91, branch_id: branch });
  section = (await call("POST", "/students/sections", { name: "A", class_id: klass.id })).id;
  let roll = 0;
  const student = async (key: keyof typeof kids, first: string, extra: Record<string, unknown>) => {
    const made = await call("POST", "/students", { first_name: first, last_name: RUN, branch_id: branch, section_id: section, roll_no: ++roll, ...extra });
    kids[key] = { id: made.id, name: `${first} ${RUN}` };
    return made;
  };
  const first = await student("asker", "Askchild", { guardians: [{ first_name: "Asad", last_name: RUN, relation: "father" }] });
  const guardian = first.guardians[0].id;
  await student("second", "Secondchild", { family_id: first.family.id, guardians: [] });
  await call("POST", `/students/${kids.second.id}/guardians/${guardian}`);
  await student("other", "Muhammad Abdul Rehman Siddiqui", { guardians: [{ first_name: "Bilal", last_name: RUN, relation: "father" }] });
  const teachers = await student("staff", "Teacherschild", { guardians: [{ first_name: "Tahira", last_name: RUN, relation: "mother" }] });

  const temporary = (await call("POST", `/students/guardians/${guardian}/login`, { username: users.parent })).temporary_password;
  await call("POST", "/auth/change-password", { current_password: temporary, new_password: OWN }, await token(users.parent, temporary));

  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const teacherId = await staffUser(users.teacher, roles.find((r) => r.key === "teacher")!.id);
  const staff = await call("POST", "/students/staff", { name: `Leave Teacher ${RUN}`, branch_id: branch, user_id: teacherId });
  await call("PUT", `/students/sections/${section}/class-teacher`, { staff_id: staff.id });
  // Office sight (academics.manage) without attendance.manage.
  const viewRole = await call("POST", "/roles", { key: `lv_view_${RUN}`, name: `Leave viewer ${RUN}`, permissions: ["attendance.view", "academics.view", "academics.manage"] });
  await staffUser(users.viewer, viewRole.id);
  // The teacher is also this child's mother: she may not decide that request.
  sql(`UPDATE guardians SET user_id = '${teacherId}' WHERE id = '${teachers.guardians[0].id}';`);
});

test.afterAll(async () => {
  flag(true);
  await api.dispose();
});

async function signIn(page: Page, username: string, password = OWN, home: RegExp = /\/(home|parent|admin)$/) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(home, { timeout: 30_000 }); // password hashing on a busy machine
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
/** Buttons and links of the page body under 44px tall. */
const smallTargets = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("main a[href], main button, main input:not([type=hidden]), main textarea")]
      .filter((e) => e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().height < 43.5)
      .map((e) => e.textContent?.trim() || e.getAttribute("name")),
  );
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
const item = (page: Page, text: string) => page.getByTestId("leave-item").filter({ hasText: text });
const request = (page: Page, text: string) => page.getByTestId("leave-request").filter({ hasText: text });

async function fillForm(page: Page, from: number, to: number, reason: string) {
  await page.getByLabel("First day").fill(day(from));
  await page.getByLabel("Last day").fill(day(to));
  await page.getByLabel("Reason").fill(reason);
  await page.getByRole("button", { name: "Send request" }).click();
}

test("flag off: nothing about leave anywhere", async ({ page }) => {
  flag(false);
  try {
    await signIn(page, users.parent);
    await expect(page.getByTestId("today-card")).toBeVisible();
    await expect(page.getByRole("link", { name: "Ask for leave" })).toHaveCount(0);
    await page.goto("/parent/attendance");
    await expect(page.getByTestId("calendar")).toBeVisible();
    await expect(page.getByRole("link", { name: "Ask for leave" })).toHaveCount(0);
    await page.goto("/parent/attendance/leave");
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();

    await signIn(page, users.teacher);
    await page.goto("/teacher");
    await expect(page.getByRole("link", { name: new RegExp(`Leave ${RUN}`) })).toBeVisible();
    await expect(page.getByTestId("leave-count")).toHaveCount(0);
    await page.goto("/teacher/attendance/leave");
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();

    await signIn(page, "admin", PW);
    await page.goto("/admin/attendance");
    await expect(page.getByRole("heading", { name: "Attendance", level: 1 })).toBeVisible();
    await expect(page.getByTestId("leave-count")).toHaveCount(0);
    await page.goto("/admin/attendance/leave");
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  } finally {
    flag(true);
  }
});

test("parent: asks from the attendance page, sees clear limits, withdraws after a confirm", async ({ page }) => {
  await signIn(page, users.parent);
  await expect(page.getByRole("link", { name: "Ask for leave" })).toBeVisible();
  await page.goto(`/parent/attendance?child=${kids.asker.id}`);
  await page.getByRole("link", { name: "Ask for leave" }).click();
  await expect(page).toHaveURL(new RegExp(`/parent/attendance/leave\\?child=${kids.asker.id}`));
  await expect(page.getByText(/at most 30 days at a time/)).toBeVisible();
  await expect(page.getByText("No leave requests yet.")).toBeVisible();

  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByText("Choose a date.").first()).toBeVisible();
  await expect(page.getByText("Write a reason (at least 3 characters).")).toBeVisible();
  await fillForm(page, 10, 40, "Family wedding");
  await expect(page.getByText("Ask for at most 30 days at a time.")).toBeVisible();
  await fillForm(page, 5, 4, "Family wedding");
  await expect(page.getByText("The last day is before the first day.")).toBeVisible();
  // What was typed is still there.
  await expect(page.getByLabel("Reason")).toHaveValue("Family wedding");
  expect(await requestsOf(kids.asker.id)).toHaveLength(0);
  await noSideScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await shot(page, "parent-errors");

  await fillForm(page, 4, 5, "Family wedding");
  await expect(page.getByText("Sent. The school's answer will show below.")).toBeVisible();
  await expect(page.getByLabel("Reason")).toHaveValue("");
  await expect(item(page, "Family wedding")).toContainText("Waiting");
  await expect(item(page, "Family wedding")).toContainText("(2 days)");

  await fillForm(page, 5, 6, "Again the same");
  await expect(page.getByRole("alert").filter({ hasText: "already a waiting or approved request" })).toBeVisible();
  await expect(page.getByLabel("Reason")).toHaveValue("Again the same");

  // No connection: the page stays, with what was typed.
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "did not answer in time" })).toBeVisible();
  await expect(page.getByLabel("Reason")).toHaveValue("Again the same");
  const offline = item(page, "Family wedding");
  await offline.getByRole("button", { name: "Withdraw" }).click();
  await offline.getByRole("button", { name: "Yes, withdraw" }).click();
  await expect(offline.getByRole("alert")).toContainText("did not answer in time");
  await offline.getByRole("button", { name: "Keep it" }).click();
  await page.context().setOffline(false);

  const wedding = item(page, "Family wedding");
  await wedding.getByRole("button", { name: "Withdraw" }).click();
  await wedding.getByRole("button", { name: "Keep it" }).click();
  await expect(wedding).toContainText("Waiting");
  await wedding.getByRole("button", { name: "Withdraw" }).click();
  await shot(page, "parent-withdraw");
  await wedding.getByRole("button", { name: "Yes, withdraw" }).click();
  await expect(wedding).toContainText("Withdrawn");
  await expect(wedding.getByRole("button", { name: "Withdraw" })).toHaveCount(0);
  expect((await requestsOf(kids.asker.id))[0].status).toBe("withdrawn");

  // Each child has its own list.
  await page.getByRole("navigation", { name: "Choose child" }).getByRole("link", { name: kids.second.name }).click();
  await expect(page.getByText("No leave requests yet.")).toBeVisible();
  await expect(page.getByLabel("Reason")).toHaveValue("");
});

test("teacher: count, list, approve, reject with a note, change, someone else first, own child", async ({ page }) => {
  await askApi(kids.asker.id, 0, 1, "Fever since morning");
  await askApi(kids.second.id, 0, 0, "Doctor visit");
  // Requests of children who are not this parent's: written straight into the throwaway database.
  const insert = (child: string, reason: string) =>
    sql(`INSERT INTO student_leave_requests (tenant_id, student_id, from_date, to_date, reason) VALUES (current_setting('app.tenant_id')::uuid, '${child}', '${day(0)}', '${day(0)}', '${reason}');`);
  insert(kids.other.id, "Cousin wedding in the village and a long reason with anunbrokenwordthatgoesonandonandonandonandonandonandon");
  insert(kids.staff.id, "Sports day elsewhere");

  await signIn(page, users.teacher);
  await page.goto("/teacher");
  await expect(page.getByTestId("leave-count")).toContainText("4 waiting");
  await noSideScroll(page);
  await shot(page, "teacher-day");
  await page.getByTestId("leave-count").click();
  await expect(page).toHaveURL(/\/teacher\/attendance\/leave$/);
  await expect(page.getByTestId("leave-request").first()).toContainText("Fever since morning"); // oldest waiting first
  await expect(request(page, "Sports day elsewhere")).toContainText("This is your own child, so someone else has to decide.");
  await expect(request(page, "Sports day elsewhere").getByRole("button")).toHaveCount(0);
  await noSideScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await shot(page, "teacher-list");

  await page.getByRole("button", { name: `Approve: ${kids.asker.name}` }).click();
  await expect(page.getByRole("status").filter({ hasText: `Approved: ${kids.asker.name}` })).toBeVisible();
  await expect(request(page, "Fever since morning")).toContainText("Approved");

  // Rejecting needs a note.
  await page.getByRole("button", { name: `Reject: ${kids.second.name}` }).click();
  await request(page, "Doctor visit").getByRole("button", { name: "Reject request" }).click();
  await expect(page.getByText("Write a note for the parent.")).toBeVisible();
  await page.getByLabel("Note for the parent").fill("Please bring the doctor's slip");
  await noSideScroll(page);
  await shot(page, "teacher-reject");
  await request(page, "Doctor visit").getByRole("button", { name: "Reject request" }).click();
  await expect(request(page, "Doctor visit")).toContainText("School's note: Please bring the doctor's slip");
  await expect(request(page, "Doctor visit")).toContainText("Rejected");

  // A decision can be changed.
  await page.getByRole("button", { name: `Approve instead: ${kids.second.name}` }).click();
  await expect(request(page, "Doctor visit")).toContainText("Approved");
  await expect(request(page, "Doctor visit")).not.toContainText("School's note");
  await page.getByRole("button", { name: `Reject instead: ${kids.second.name}` }).click();
  await page.getByLabel("Note for the parent").fill("Please bring the doctor's slip");
  await request(page, "Doctor visit").getByRole("button", { name: "Reject request" }).click();
  await expect(request(page, "Doctor visit")).toContainText("Rejected");

  // Someone else decided first: nothing is overwritten.
  const all = (await call("GET", "/attendance/leave-requests?page_size=200")).items as { id: string; student_id: string; version: number }[];
  const theirs = all.find((r) => r.student_id === kids.other.id)!;
  await call("PUT", `/attendance/leave-requests/${theirs.id}/decision`, { decision: "rejected", note: "Exams that day", version: theirs.version });
  await page.getByRole("button", { name: `Approve: ${kids.other.name}` }).click();
  const stale = request(page, kids.other.name);
  await expect(stale.getByRole("alert")).toContainText("This request was already changed, so nothing was saved now.");
  await expect(stale.getByRole("button", { name: /Approve|Reject/ })).toHaveCount(0);
  await shot(page, "teacher-stale");
  await stale.getByRole("button", { name: "Reload the list" }).click();
  await expect(stale).toContainText("School's note: Exams that day");

  // Filters, and the message survives when the request leaves the filter.
  await page.getByRole("navigation", { name: "Show" }).getByRole("link", { name: "Rejected" }).click();
  await expect(page).toHaveURL(/status=rejected/);
  await expect(page.getByTestId("leave-request")).toHaveCount(2);
  await page.getByRole("button", { name: `Approve instead: ${kids.other.name}` }).click();
  await expect(page.getByRole("status").filter({ hasText: `Approved: ${kids.other.name}` })).toBeVisible();
  await expect(page.getByTestId("leave-request")).toHaveCount(1);
  await page.getByRole("navigation", { name: "Show" }).getByRole("link", { name: "Withdrawn" }).click();
  await expect(request(page, "Family wedding")).toContainText("Withdrawn");
  await expect(request(page, "Family wedding").getByRole("button")).toHaveCount(0);
  await page.getByRole("navigation", { name: "Show" }).getByRole("link", { name: "Waiting" }).click();
  await expect(page.getByTestId("leave-request")).toHaveCount(1); // the teacher's own child
  await expect(page.getByTestId("leave-waiting")).toHaveText("1 waiting");
});

test("office and view-only: the count, paging, and no buttons without the right", async ({ page }) => {
  sql(
    `INSERT INTO student_leave_requests (tenant_id, student_id, from_date, to_date, reason, status)
     SELECT current_setting('app.tenant_id')::uuid, '${kids.other.id}', DATE '${day(20)}', DATE '${day(20)}', 'Old one ' || n, 'withdrawn' FROM generate_series(1, 25) n;`,
  );
  await signIn(page, "admin", PW);
  await page.goto("/admin/attendance");
  await expect(page.getByTestId("leave-count")).toContainText("1 waiting");
  await noSideScroll(page);
  await page.getByTestId("leave-count").click();
  await expect(page.getByTestId("leave-request")).toHaveCount(20);
  await expect(request(page, "Sports day elsewhere").getByRole("button", { name: /Approve/ })).toBeVisible();
  await page.getByRole("link", { name: "Next" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByText(/^Page 2 of /)).toBeVisible();
  await expect(page.getByTestId("leave-request").first()).toBeVisible();
  await noSideScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/admin/attendance/leave");
  await noSideScroll(page);
  await shot(page, "office-desktop");
  await page.setViewportSize({ width: 360, height: 800 });

  await signIn(page, users.viewer);
  await page.goto("/admin/attendance/leave");
  await expect(page.getByTestId("leave-request").first()).toBeVisible();
  await expect(page.getByTestId("leave-request").getByRole("button")).toHaveCount(0);
  await expect(page.getByText("This is your own child")).toHaveCount(0);
});

test("parent sees the school's note", async ({ page }) => {
  await signIn(page, users.parent);
  await page.goto(`/parent/attendance/leave?child=${kids.second.id}`);
  await expect(item(page, "Doctor visit")).toContainText("School's note: Please bring the doctor's slip");
  await expect(item(page, "Doctor visit")).toContainText("Rejected");
  await page.goto(`/parent/attendance/leave?child=${kids.asker.id}`);
  const fever = item(page, "Fever since morning");
  await expect(fever).toContainText("Approved");
  await expect(fever).toContainText("up to and including its first day");
  await expect(fever.getByRole("button", { name: "Withdraw" })).toBeVisible();
  await noSideScroll(page);
  await shot(page, "parent-list");
});

test("sheet: approved leave is pre-selected but not saved; hints for a saved mark and a waiting request", async ({ page }) => {
  await askApi(kids.second.id, 0, 0, "Waiting one");
  await signIn(page, users.teacher);
  await page.goto("/teacher");
  await expect(page.getByRole("link", { name: new RegExp(`Leave ${RUN}`) })).toContainText("Not marked");
  await page.goto(`/teacher/attendance?section=${section}`);
  const row = (name: string) => page.getByRole("listitem").filter({ hasText: name });
  const pressed = (name: string, status: string) => expect(row(name).getByRole("button", { name: `${status}: ${name}` })).toHaveAttribute("aria-pressed", "true");
  await pressed(kids.asker.name, "Leave");
  await expect(row(kids.asker.name)).toContainText("Approved leave");
  await expect(page.getByRole("group", { name: kids.asker.name })).toHaveAccessibleDescription("Approved leave");
  await pressed(kids.second.name, "Present");
  await expect(row(kids.second.name)).toContainText("Asked for leave (waiting)");
  await expect(page.getByText("Not saved yet. Approved leave is LV")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save attendance (4)" })).toBeEnabled();
  await noSideScroll(page);
  expect((await page.getByRole("button", { name: "Save attendance (4)" }).locator("..").boundingBox())!.height).toBeLessThanOrEqual(150);
  await shot(page, "sheet-before");
  // Nothing was written, and leaving an untouched sheet asks nothing.
  expect((await call("GET", `/attendance/sections/${section}`)).marked).toBe(false);
  await page.getByRole("link", { name: "Back to my classes" }).click();
  await expect(page).toHaveURL(/\/teacher$/);

  await page.goto(`/teacher/attendance?section=${section}`);
  await page.getByRole("button", { name: "Save attendance (4)" }).click();
  await expect(page.getByText("Attendance saved.")).toBeVisible();
  const saved = (await call("GET", `/attendance/sections/${section}`)).students as { student_id?: string; name: string; status: string }[];
  expect(saved.find((s) => s.name === kids.asker.name)!.status).toBe("LV");
  expect(saved.find((s) => s.name === kids.second.name)!.status).toBe("P");

  // Approved after the sheet was saved: the mark stays, with a hint.
  const waiting = (await call("GET", "/attendance/leave-requests?status=pending")).items as { id: string; reason: string; version: number }[];
  const late = waiting.find((r) => r.reason === "Waiting one")!;
  await call("PUT", `/attendance/leave-requests/${late.id}/decision`, { decision: "approved", version: late.version });
  await page.reload();
  await pressed(kids.second.name, "Present");
  await expect(row(kids.second.name)).toContainText("Approved leave, but saved as Present.");
  await expect(page.getByText("Saved. No unsaved changes.")).toBeVisible();
  await noSideScroll(page);
  await shot(page, "sheet-differs");
  await row(kids.second.name).getByRole("button", { name: `Leave: ${kids.second.name}` }).click();
  await expect(row(kids.second.name)).toContainText("Approved leave");
  await expect(row(kids.second.name)).not.toContainText("but saved as");

  await signIn(page, "admin", PW);
  await page.goto(`/admin/attendance/${section}`);
  await expect(row(kids.second.name)).toContainText("Approved leave, but saved as Present.");
});
