import { execSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { expect as baseExpect, test, type APIRequestContext, type Browser, type Page, type Request } from "@playwright/test";

// QA for parent logins for a whole section: a full class of 33 parents, second runs, lost slips, two office
// users, busy and hourly limits, expiry, moved students, roles and switches, Back, two schools. Writes in
// both seed schools and changes the current session: throwaway database only. QA_PSQL = a psql command.

const expect = baseExpect.configure({ timeout: 30_000 });
const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const PSQL = process.env.QA_PSQL ?? "";
const OUT = process.env.QA_OUT ?? "";
const A = "city-grammar";
const B = "al-noor";
const RUN = Date.now().toString(36);
const OWN = "Parent-own-pass-77!";
const PHONES = String(Date.now()).slice(-6);

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
const admin: Record<string, string> = {};
const guardian: Record<string, string> = {};
const student: Record<string, string> = {};
let branch = "";
let other = "";
let secA = "";
let secB = "";
let nameA = "";
let nameB = "";
type Slip = { username: string; password: string };
let slips: Record<string, Slip> = {};

const as = (school: string, token?: string) => ({ "X-Tenant": school, ...(token ? { Authorization: `Bearer ${token}` } : {}) });
const req = (method: string, school: string, path: string, data?: unknown, token = admin[school]) => api.fetch(`${API}/api/v1${path}`, { method, headers: as(school, token), data });
async function ok(method: string, school: string, path: string, data?: unknown, token = admin[school]) {
  const res = await req(method, school, path, data, token);
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const login = (school: string, username: string, password: string) => req("POST", school, "/auth/login", { username, password }, "");
type Row = { guardian_id: string; status: string; username: string | null; valid_until: string | null; blocked_reason: string | null; children: { id: string }[]; first_name: string };
const list = async (section: string, school = A, token = admin[school]) => (await ok("GET", school, `/students/parent-logins?section_id=${section}`, undefined, token)) as { rows: Row[]; counts: Record<string, number> };
const rowOf = async (section: string, key: string) => (await list(section)).rows.find((r) => r.guardian_id === guardian[key])!;
type Result = { guardian_id: string; outcome: string; reason: string | null; username: string | null; temporary_password: string | null };
const batch = async (section: string, keys: string[], token = admin[A]) => {
  const rows = (await list(section)).rows;
  return req("POST", A, "/students/parent-logins", { section_id: section, guardians: keys.map((k) => ({ guardian_id: guardian[k], seen_valid_until: rows.find((r) => r.guardian_id === guardian[k])?.valid_until ?? null })) }, token);
};
const sql = (statement: string, school = A) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, { input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${school}';\n${statement}` }).toString();
const flag = (on: boolean) =>
  sql(
    on
      ? `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT id, 'parent_portal' FROM tenants WHERE slug = '${A}' ON CONFLICT DO NOTHING;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'parent_portal' AND tenant_id = (SELECT id FROM tenants WHERE slug = '${A}');`,
  );

async function makeSection(school: string, className: string, name: string, branchId: string) {
  const cls = await ok("POST", school, "/students/classes", { name: className, level_order: 1, branch_id: branchId });
  return { id: (await ok("POST", school, "/students/sections", { name, class_id: cls.id })).id as string, class: cls.id as string };
}
const mainBranch = async (school: string) => ((await ok("GET", school, "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;
async function family(key: string, section: string, first: string, phone?: string, school = A) {
  const a = await ok("POST", school, "/students", { first_name: `Kid${key}`, last_name: RUN, section_id: section, guardians: [{ first_name: first, last_name: RUN, relation: "father", ...(phone ? { phone } : {}) }] });
  guardian[key] = a.guardians[0].id;
  student[key] = a.id;
  return a.family.id as string;
}
const sibling = async (key: string, familyId: string, section: string) => {
  const s = await ok("POST", A, "/students", { first_name: `Sib${key}`, last_name: RUN, section_id: section, family_id: familyId, guardians: [] });
  await ok("POST", A, `/students/${s.id}/guardians/${guardian[key]}`);
};
async function staffUser(school: string, username: string, roles: { role: string; branch_id: string | null }[]) {
  const user = await ok("POST", school, "/users", { username, temporary_password: "Temp-QA-pass-12345" });
  const all = (await ok("GET", school, "/roles")) as { id: string; key: string }[];
  for (const r of roles) await ok("POST", school, `/users/${user.id}/roles`, { role_id: all.find((x) => x.key === r.role)!.id, branch_id: r.branch_id });
  const first = (await (await login(school, username, "Temp-QA-pass-12345")).json()).access_token;
  await ok("POST", school, "/auth/change-password", { current_password: "Temp-QA-pass-12345", new_password: PW }, first);
  return (await (await login(school, username, PW)).json()).access_token as string;
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(180_000);
  api = await playwright.request.newContext();
  for (const s of [A, B]) admin[s] = (await (await login(s, "admin", PW)).json()).access_token;
  flag(true);
  branch = await mainBranch(A);
  other = (await ok("POST", A, "/branches", { name: `Far ${RUN}` })).id;
  const one = await makeSection(A, `Full ${RUN}`, "A", branch);
  secA = one.id;
  secB = (await ok("POST", A, "/students/sections", { name: "B", class_id: one.class })).id;
  [nameA, nameB] = [`Full ${RUN} - A`, `Full ${RUN} - B`];
  for (let i = 0; i < 28; i++) await family(`p${i}`, secA, `Par${String(i).padStart(2, "0")}`, `0300${PHONES}${String(i).padStart(2, "0")}`.slice(0, 11));
  await sibling("twins", await family("twins", secA, "Twins"), secA);
  const fam = await family("two", secA, "Twosections");
  await sibling("two", fam, secB);
  await family("phone1", secA, "Samephoneone", `0333${PHONES}1`);
  await family("phone2", secA, "Samephonetwo", `0333${PHONES}1`);
  await family("staff", secA, "Alsostaff", `0344${PHONES}1`);
  await staffUser(A, `0344${PHONES}1`, [{ role: "teacher", branch_id: null }]);
});

test.afterAll(async () => {
  flag(true);
  await api.dispose();
});

async function signIn(page: Page, user: string, password: string, school = A) {
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(user);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}
async function office(browser: Browser, section: string, label: string, user = "admin", school = A, width = 360) {
  const page = await (await browser.newContext({ viewport: { width, height: 800 } })).newPage();
  await signIn(page, user, PW, school);
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/admin/students/parent-logins");
  await page.getByLabel("Class and section").selectOption({ label });
  await page.getByRole("button", { name: "Show parents" }).click();
  await expect(page).toHaveURL(new RegExp(`section_id=${section}`));
  await page.waitForLoadState("networkidle"); // ticking before the page is live would be lost
  return page;
}
const slipsOn = async (page: Page) =>
  Object.fromEntries(
    (await page.locator("body > .print-sheet > .slip").evaluateAll((els) => els.map((el) => [el.querySelector("p")!.textContent!, [...el.querySelectorAll(".slip-code")].map((c) => c.textContent!)] as const))).map(([title, [username, password]]) => [title.replace("Parent app login for ", "").replace(` ${RUN}`, ""), { username: username!, password: password! }]),
  ) as Record<string, Slip>;
const row = (page: Page, name: string) => page.locator("main li").filter({ hasText: name });
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const counts = (page: Page) => page.getByRole("list", { name: "Parents by login status" });
const actions = (page: Page) => {
  const sent: Request[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) sent.push(r);
  });
  return sent;
};
function questions(page: Page) {
  const answer = { yes: false, asked: [] as string[] };
  page.on("dialog", (d) => {
    answer.asked.push(d.message());
    void (answer.yes ? d.accept() : d.dismiss());
  });
  return answer;
}
const LEAVE = "The password is not shown again. Leave this page?";

test("a full class: 33 logins, printed slips, usernames all different, the PDF", async ({ browser }) => {
  const page = await office(browser, secA, nameA);
  await expect(counts(page)).toContainText("No login: 33");
  await expect(row(page, "Twins")).toHaveCount(1);
  for (const child of ["Kidtwins", "Sibtwins"]) await expect(row(page, "Twins")).toContainText(`${child} ${RUN}`);
  const sent = actions(page);
  await page.getByRole("button", { name: "Make logins (33)" }).click();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText("Done: 33 made, 0 skipped.")).toBeVisible({ timeout: 120_000 });
  expect(sent.length).toBe(4);
  slips = await slipsOn(page);
  expect(Object.keys(slips)).toHaveLength(33);
  expect(new Set(Object.values(slips).map((s) => s.username)).size).toBe(33);
  expect(slips.Samephoneone!.username).not.toBe(slips.Samephonetwo!.username);
  expect(slips.Alsostaff!.username).not.toBe(`0344${PHONES}1`);
  await noSideScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await noSideScroll(page);
  if (OUT) await page.screenshot({ path: `${OUT}/board-1280.png` });
  await page.setViewportSize({ width: 360, height: 800 });
  if (OUT) await page.screenshot({ path: `${OUT}/board-360.png` });
  await page.emulateMedia({ media: "print" });
  const pdf = await page.pdf({ format: "A4", preferCSSPageSize: true, ...(OUT ? { path: `${OUT}/slips.pdf` } : {}) });
  expect(pdf.toString("latin1").match(/\/Type\s*\/Page(?![s])/g)!.length).toBe(5); // 33 slips, 8 to a page
  await page.context().close();
});

test("parents sign in with the printed password and change it; a second run never touches them", async ({ browser }) => {
  const changed = ["Par01", "Par02", "Par03", "Par04", "Samephonetwo"];
  for (const name of changed.slice(0, 2)) {
    const page = await (await browser.newContext()).newPage();
    await signIn(page, slips[name]!.username, slips[name]!.password);
    await expect(page).toHaveURL(/\/change-password/);
    await page.getByLabel("Current password").fill(slips[name]!.password);
    await page.getByLabel("New password", { exact: true }).fill(OWN);
    await page.getByLabel("Repeat new password").fill(OWN);
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(page).toHaveURL(/\/parent$/);
    await expect(page.getByTestId("child-card")).toContainText(RUN);
    await page.context().close();
  }
  for (const name of changed.slice(2)) {
    const token = (await (await login(A, slips[name]!.username, slips[name]!.password)).json()).access_token;
    await ok("POST", A, "/auth/change-password", { current_password: slips[name]!.password, new_password: OWN }, token);
  }
  // Par05 signs in and leaves the password unchanged.
  expect((await login(A, slips.Par05!.username, slips.Par05!.password)).status()).toBe(200);

  const page = await office(browser, secA, nameA);
  await expect(counts(page)).toContainText("Active: 6");
  await expect(counts(page)).toContainText("Never signed in: 27");
  for (const name of [...changed, "Par05"]) await expect(row(page, name).getByRole("checkbox"), name).toHaveCount(0);
  expect(await page.getByRole("checkbox", { checked: true }).count()).toBe(0); // nothing is replaced unasked
  await expect(page.getByRole("button", { name: "Make logins (0)" })).toBeDisabled();
  await page.context().close();

  // Even asked straight from the API, active parents are skipped and keep their password.
  const keys = ["p1", "p2", "p3", "p4", "p5", "phone2"];
  const results = (await (await batch(secA, keys)).json()) as Result[];
  expect(results.map((r) => [r.outcome, r.reason])).toEqual(keys.map(() => ["skipped", "active"]));
  expect((await login(A, slips.Par01!.username, OWN)).status()).toBe(200);
});

test("a lost slip: the new password works and the old one is dead", async ({ browser }) => {
  const page = await office(browser, secA, nameA);
  await row(page, "Par07").getByRole("checkbox").check();
  await page.getByRole("button", { name: "Make logins (1)" }).click();
  await expect(page.getByText("New logins: 0. New passwords that replace an older slip: 1.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText("Done: 1 made, 0 skipped.")).toBeVisible();
  const next = (await slipsOn(page)).Par07!;
  expect(next.username).toBe(slips.Par07!.username);
  expect((await login(A, next.username, slips.Par07!.password)).status()).toBe(401);
  expect((await login(A, next.username, next.password)).status()).toBe(200);
  await page.context().close();
});

test("siblings in two sections: one login, seen from both, a stale page does not replace it", async ({ browser }) => {
  const before = await rowOf(secB, "two");
  expect(before.status).toBe("never_signed_in");
  expect(before.username).toBe(slips.Twosections!.username);
  expect(before.children).toHaveLength(1);
  const res = await req("POST", A, "/students/parent-logins", { section_id: secB, guardians: [{ guardian_id: guardian.two, seen_valid_until: null }] });
  expect(((await res.json()) as Result[])[0]).toMatchObject({ outcome: "skipped", reason: "changed" });
  expect((await login(A, slips.Twosections!.username, slips.Twosections!.password)).status()).toBe(200);
  const page = await office(browser, secB, nameB);
  await expect(row(page, "Twosections")).toContainText(`Sibtwo ${RUN}`);
  await expect(row(page, "Twosections")).not.toContainText(`Kidtwo ${RUN}`);
  await page.context().close();
});

test("two office users: same section gives each parent exactly one password; other sections run side by side", async ({ browser }) => {
  const second = `office-${RUN}`;
  await staffUser(A, second, [{ role: "admin", branch_id: null }]);
  const cls = await makeSection(A, `Pair ${RUN}`, "A", branch);
  const cls2 = await makeSection(A, `Pair2 ${RUN}`, "A", branch);
  for (let i = 0; i < 14; i++) await family(`t${i}`, cls.id, `Twin${String(i).padStart(2, "0")}`);
  for (let i = 0; i < 12; i++) await family(`u${i}`, cls2.id, `Uni${String(i).padStart(2, "0")}`);

  const one = await office(browser, cls.id, `Pair ${RUN} - A`);
  const two = await office(browser, cls.id, `Pair ${RUN} - A`, second);
  for (const p of [one, two]) {
    await p.getByRole("button", { name: "Make logins (14)" }).click();
  }
  await Promise.all([one, two].map((p) => p.getByRole("button", { name: "Yes, make them" }).click()));
  for (const p of [one, two]) await expect(p.getByText(/^Done: \d+ made, \d+ skipped\./)).toBeVisible({ timeout: 120_000 });
  const made = [await slipsOn(one), await slipsOn(two)];
  const names = made.flatMap((m) => Object.keys(m));
  expect(names).toHaveLength(14);
  expect(new Set(names).size).toBe(14);
  for (const m of made) for (const [name, s] of Object.entries(m)) expect((await login(A, s.username, s.password)).status(), name).toBe(200);

  await one.context().close();
  await two.context().close();
  const x = await office(browser, cls2.id, `Pair2 ${RUN} - A`);
  const y = await office(browser, secB, nameB, second);
  await family("late", secB, "Latecomer");
  await y.reload();
  await y.waitForLoadState("networkidle");
  await x.getByRole("button", { name: "Make logins (12)" }).click();
  await y.getByRole("button", { name: "Make logins (1)" }).click();
  await Promise.all([x, y].map((p) => p.getByRole("button", { name: "Yes, make them" }).click()));
  await expect(x.getByText("Done: 12 made, 0 skipped.")).toBeVisible({ timeout: 90_000 });
  await expect(y.getByText("Done: 1 made, 0 skipped.")).toBeVisible({ timeout: 90_000 });
  await x.context().close();
  await y.context().close();
});

test("busy: another run holds the school's turn, the page sends again and finishes", async ({ browser }) => {
  const second = `busy-${RUN}`;
  const token = await staffUser(A, second, [{ role: "admin", branch_id: null }]);
  const c = await makeSection(A, `Busy ${RUN}`, "A", branch);
  const d = await makeSection(A, `Busy2 ${RUN}`, "A", branch);
  for (let i = 0; i < 3; i++) await family(`b${i}`, c.id, `Busyp${i}`);
  await family("bx", d.id, "Holder");
  const page = await office(browser, c.id, `Busy ${RUN} - A`);
  const sent = actions(page);

  // Writes to users wait: the first run holds the school's only turn while it waits.
  const lock = spawn(`${PSQL} -v ON_ERROR_STOP=1`, { shell: true, stdio: ["pipe", "ignore", "inherit"] });
  lock.stdin!.end("BEGIN; LOCK TABLE users IN EXCLUSIVE MODE; SELECT pg_sleep(16); COMMIT;\n");
  await new Promise((done) => setTimeout(done, 1500));
  const holding = batch(d.id, ["bx"], token).then((r) => r.status());
  await page.getByRole("button", { name: "Make logins (3)" }).click();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText("Done: 3 made, 0 skipped.")).toBeVisible({ timeout: 90_000 });
  const first = await holding;
  console.log(`  the holding run answered ${first}; the page sent ${sent.length} times`);
  expect(sent.length).toBeGreaterThan(1);
  expect([200, 503]).toContain(first);
  for (const s of Object.values(await slipsOn(page))) expect((await login(A, s.username, s.password)).status()).toBe(200);
  await page.context().close();
});

test("the hourly limit stops the run with a clear text and writes nothing", async ({ browser }) => {
  const second = `hour-${RUN}`;
  const token = await staffUser(A, second, [{ role: "admin", branch_id: null }]);
  const c = await makeSection(A, `Hour ${RUN}`, "A", branch);
  for (let i = 0; i < 12; i++) await family(`h${i}`, c.id, `Hourp${String(i).padStart(2, "0")}`);
  const userId = ((await ok("GET", A, "/users")) as { id: string; username: string }[]).find((u) => u.username === second)!.id;
  // 589 of 600 used this hour: the first ten fit, the last two do not.
  sql(`INSERT INTO number_sequences (tenant_id, key, last_value) VALUES (current_setting('app.tenant_id')::uuid, 'parent_batch:${userId}/' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24'), 589);`);
  const page = await office(browser, c.id, `Hour ${RUN} - A`, second);
  await page.getByRole("button", { name: "Make logins (12)" }).click();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText("The hourly limit for new passwords is reached. Try the rest in an hour.")).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText("Slips ready: 10")).toBeVisible();
  await expect(page.locator('main [data-testid="row-result"]').filter({ hasText: "Not made." })).toHaveCount(2);
  expect((await list(c.id, A, token)).counts).toMatchObject({ none: 2, never_signed_in: 10 });
  await noSideScroll(page);
  await page.context().close();
});

test("expiry: said at sign-in, never signed in on the page, a new password works", async ({ browser }) => {
  sql(`UPDATE users SET temp_password_expires_at = now() - interval '1 minute' WHERE username IN ('${slips.Par08!.username}', '${slips.Par05!.username}') AND tenant_id = current_setting('app.tenant_id')::uuid;`);
  for (const name of ["Par08", "Par05"]) {
    const res = await login(A, slips[name]!.username, slips[name]!.password);
    expect(res.status(), name).toBe(403);
    expect((await res.json()).detail).toContain("expired");
  }
  const page = await office(browser, secA, nameA);
  for (const name of ["Par08", "Par05"]) {
    await expect(row(page, name)).toContainText("Never signed in");
    await expect(row(page, name).getByRole("checkbox")).not.toBeChecked();
    await row(page, name).getByRole("checkbox").check();
  }
  await page.getByRole("button", { name: "Make logins (2)" }).click();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText("Done: 2 made, 0 skipped.")).toBeVisible();
  for (const s of Object.values(await slipsOn(page))) expect((await login(A, s.username, s.password)).status()).toBe(200);
  // A parent who had chosen a password is not touched by any of this.
  expect((await login(A, slips.Par01!.username, OWN)).status()).toBe(200);
  await page.context().close();
});

test("moved, disabled, another branch: each row says why and nothing is made", async ({ browser }) => {
  const c = await makeSection(A, `Move ${RUN}`, "A", branch);
  const d = (await ok("POST", A, "/students/sections", { name: "B", class_id: c.class })).id;
  await family("m1", c.id, "Mover");
  await family("m2", c.id, "Stayer");
  await family("m3", c.id, "Switchedoff");
  const farFamily = await family("m4", c.id, "Farparent");
  const far = await ok("POST", A, "/students", { first_name: "Farkid", last_name: RUN, branch_id: other, family_id: farFamily, guardians: [] });
  await ok("POST", A, `/students/${far.id}/guardians/${guardian.m4}`);
  await ok("POST", A, `/students/guardians/${guardian.m3}/login`, {});
  await ok("POST", A, `/students/guardians/${guardian.m3}/login/disable`);

  // Head office sees the far child's parent as an ordinary row.
  expect((await rowOf(c.id, "m4")).status).toBe("none");
  const limited = `one-${RUN}`;
  const token = await staffUser(A, limited, [{ role: "admin", branch_id: branch }]);
  const blocked = (await list(c.id, A, token)).rows.find((r) => r.guardian_id === guardian.m4)!;
  expect([blocked.status, blocked.blocked_reason, blocked.username]).toEqual(["blocked", "other_branch", null]);
  const tried = (await (await req("POST", A, "/students/parent-logins", { section_id: c.id, guardians: [{ guardian_id: guardian.m4, seen_valid_until: null }] }, token)).json()) as Result[];
  expect(tried[0]).toMatchObject({ outcome: "skipped", reason: "other_branch", temporary_password: null });

  const page = await office(browser, c.id, `Move ${RUN} - A`, limited);
  await expect(row(page, "Farparent")).toContainText("Has a child in another branch: ask the head office.");
  await expect(row(page, "Farparent").getByRole("checkbox")).toHaveCount(0);
  await expect(row(page, "Switchedoff")).toContainText("Disabled");
  await expect(row(page, "Switchedoff").getByRole("checkbox")).toHaveCount(0);
  await ok("PUT", A, `/students/${student.m1}/enrollment`, { section_id: d }); // moved after the list was loaded
  await page.getByRole("button", { name: "Make logins (2)" }).click();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText("Done: 1 made, 1 skipped.")).toBeVisible();
  await expect(row(page, "Mover")).toContainText("no child of this parent is in this section now");
  await noSideScroll(page);
  expect((await rowOf(d, "m1")).status).toBe("none");
  await page.context().close();
});

test("teacher, parent, view only, flag off and module off get nothing", async ({ page }) => {
  const teacher = await staffUser(A, `teach-${RUN}`, [{ role: "teacher", branch_id: null }]);
  const viewer = (await (await login(A, "accountant", PW)).json()).access_token;
  const parent = (await (await login(A, slips.Par01!.username, OWN)).json()).access_token;
  const body = { section_id: secA, guardians: [{ guardian_id: guardian.p9, seen_valid_until: null }] };
  const refused = async (who: string, token: string, codes: number[]) => {
    for (const [method, path, data] of [["GET", `/students/parent-logins?section_id=${secA}`, undefined], ["POST", "/students/parent-logins", body]] as const) {
      const res = await req(method, A, path, data, token);
      expect(codes, `${who} ${method}: ${res.status()}`).toContain(res.status());
      expect(await res.text()).not.toContain(slips.Par09!.username);
    }
  };
  await refused("teacher", teacher, [403]);
  await refused("accountant", viewer, [403]);
  await refused("parent", parent, [403]);
  await refused("anonymous", "", [401]);
  // School B's office on school A's section and guardian.
  expect((await req("GET", B, `/students/parent-logins?section_id=${secA}`)).status()).toBe(404);
  expect((await req("POST", B, "/students/parent-logins", body)).status()).toBe(404);

  await signIn(page, slips.Par01!.username, OWN);
  await expect(page).toHaveURL(/\/parent$/);
  await page.goto(`/admin/students/parent-logins?section_id=${secA}`);
  await expect(page).toHaveURL(/\/parent$/);

  flag(false);
  await refused("flag off", admin[A]!, [403]);
  flag(true);
  let su = "";
  for (let i = 0; i < 3 && !su; i++) {
    const step = await (await api.post(`${PLAT}/platform/v1/auth/login`, { data: { email: "super@fss.localhost", password: "fss-dev-super-2026" } })).json();
    const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const bits = [..."JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"].map((c) => abc.indexOf(c).toString(2).padStart(5, "0")).join(""); // seed fixture
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
    const h = createHmac("sha1", Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))).update(msg).digest();
    const code = String((h.readUInt32BE(h[h.length - 1]! & 0xf) & 0x7fffffff) % 1_000_000).padStart(6, "0");
    const res = await api.post(`${PLAT}/platform/v1/auth/totp`, { data: { challenge_token: step.challenge_token, code } });
    if (res.ok()) su = (await res.json()).access_token;
    else await new Promise((done) => setTimeout(done, 31_000 - (Date.now() % 30_000)));
  }
  const headers = { Authorization: `Bearer ${su}` };
  const school = (await (await api.get(`${PLAT}/platform/v1/schools?q=${A}`, { headers, maxRetries: 2 })).json()).items.find((s: { slug: string }) => s.slug === A).id;
  const set = async (enabled: boolean) => expect((await api.put(`${PLAT}/platform/v1/schools/${school}/modules/students`, { headers, data: { enabled }, maxRetries: 2 })).ok()).toBe(true);
  try {
    await set(false);
    await refused("module off", admin[A]!, [403]);
  } finally {
    await set(true);
  }
});

test("no current session and an empty section say so", async ({ browser }) => {
  const c = await makeSection(A, `Empty ${RUN}`, "A", branch);
  const page = await office(browser, c.id, `Empty ${RUN} - A`);
  await expect(page.getByText("No students with a main guardian in this section.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Make logins/ })).toHaveCount(0);
  const current = sql("SELECT id FROM academic_sessions WHERE is_current AND tenant_id = current_setting('app.tenant_id')::uuid;").trim().split("\n").at(-1)!;
  try {
    sql("UPDATE academic_sessions SET is_current = false WHERE tenant_id = current_setting('app.tenant_id')::uuid;");
    expect((await req("GET", A, `/students/parent-logins?section_id=${secA}`)).status()).toBe(409);
    await page.goto(`/admin/students/parent-logins?section_id=${secA}`);
    const main = page.locator("main");
    await expect(main.getByRole("alert")).toBeVisible();
    console.log(`  no current session, the page says: "${(await main.getByRole("alert").first().innerText()).replace(/\n/g, " ")}"`);
  } finally {
    sql(`UPDATE academic_sessions SET is_current = true WHERE id = '${current}';`);
  }
  await page.context().close();
});

test("Back: asks with slips, not after they are gone, and history stays whole", async ({ browser }) => {
  const c = await makeSection(A, `Back ${RUN}`, "A", branch);
  for (let i = 0; i < 3; i++) await family(`k${i}`, c.id, `Backp${i}`);
  const page = await (await browser.newContext({ viewport: { width: 360, height: 800 } })).newPage();
  const q = questions(page);
  await signIn(page, "admin", PW);
  await expect(page).toHaveURL(/\/home$/);
  // The students list: nothing is guarded, Back is one press.
  await page.goto("/admin/students");
  await page.goto(`/admin/students/${student.k0}`);
  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/students$/);
  expect(q.asked).toEqual([]);

  // The single panel: asks while the password is on screen; after Done one Back leaves.
  await page.goto(`/admin/students/${student.k0}`);
  await page.waitForLoadState("networkidle");
  const panel = page.getByRole("group", { name: `Parent app login of Backp0 ${RUN}` });
  await panel.getByRole("button", { name: "Create login" }).click();
  await expect(panel.getByTestId("temp-password")).toBeVisible();
  await page.goBack();
  await expect.poll(() => q.asked.length).toBe(1);
  await expect(panel.getByTestId("temp-password")).toBeVisible();
  await panel.getByRole("button", { name: "Done" }).click();
  await panel.getByRole("button", { name: "Yes, hide it" }).click();
  await expect(panel.getByTestId("temp-password")).toHaveCount(0);
  await page.waitForTimeout(500);
  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/students$/);
  expect(q.asked).toEqual([LEAVE]);

  // The section picker asks too; "no" keeps the slips, "yes" goes to the other section.
  await page.goto("/admin/students/parent-logins");
  await page.getByLabel("Class and section").selectOption({ label: `Back ${RUN} - A` });
  await page.getByRole("button", { name: "Show parents" }).click();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Make logins (2)" }).click();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText("Slips ready: 2")).toBeVisible();
  await page.getByLabel("Class and section").selectOption({ label: nameB });
  await page.getByRole("button", { name: "Show parents" }).click();
  expect(q.asked).toEqual([LEAVE, LEAVE]);
  await expect(page.getByText("Slips ready: 2")).toBeVisible();
  q.yes = true;
  await page.getByRole("button", { name: "Show parents" }).click();
  await expect(page).toHaveURL(new RegExp(`section_id=${secB}`));
  await expect(page.getByTestId("slips")).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`section_id=${c.id}`));
  await expect(page.getByTestId("slips")).toHaveCount(0);

  // A refresh with slips asks (the browser's own question); afterwards Back gets out without asking.
  await page.goto("/admin/students");
  await page.goto(`/admin/students/parent-logins?section_id=${c.id}`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("checkbox").first().check();
  await page.getByRole("button", { name: "Make logins (1)" }).click();
  await page.getByRole("button", { name: "Yes, make them" }).click();
  await expect(page.getByText("Slips ready: 1")).toBeVisible();
  const asked = q.asked.length;
  await page.reload();
  expect(q.asked.length).toBe(asked + 1);
  await expect(page.getByTestId("slips")).toHaveCount(0);
  let presses = 0;
  while (!/\/admin\/students$/.test(page.url()) && presses < 4) {
    await page.goBack();
    presses++;
    await page.waitForTimeout(700);
  }
  console.log(`  after a refresh, Back presses to leave: ${presses}`);
  expect(presses).toBeLessThanOrEqual(2);
  expect(q.asked.length).toBe(asked + 1);
  await page.context().close();
});

test("two schools at once: same names and phone, separate logins and slips", async ({ browser }) => {
  const phone = `0355${PHONES}1`;
  sql(`INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT id, 'parent_portal' FROM tenants WHERE slug = '${B}' ON CONFLICT DO NOTHING;`, B);
  const made: Record<string, { section: string; label: string }> = {};
  for (const school of [A, B]) {
    const c = await makeSection(school, `Both ${RUN}`, "A", await mainBranch(school));
    await family(`s-${school}`, c.id, "Ahmedkhan", phone, school);
    made[school] = { section: c.id, label: `Both ${RUN} - A` };
  }
  const pages = [await office(browser, made[A]!.section, made[A]!.label), await office(browser, made[B]!.section, made[B]!.label, "admin", B)];
  for (const p of pages) await p.getByRole("button", { name: "Make logins (1)" }).click();
  await Promise.all(pages.map((p) => p.getByRole("button", { name: "Yes, make them" }).click()));
  for (const p of pages) await expect(p.getByText("Done: 1 made, 0 skipped.")).toBeVisible({ timeout: 60_000 });
  const [a, b] = [(await slipsOn(pages[0]!)).Ahmedkhan!, (await slipsOn(pages[1]!)).Ahmedkhan!];
  expect([a.username, b.username]).toEqual([phone, phone]);
  expect((await login(B, a.username, a.password)).status()).toBe(401);
  expect((await login(A, b.username, b.password)).status()).toBe(401);
  for (const [i, s] of [a, b].entries()) {
    const school = [A, B][i]!;
    await expect(pages[i]!.locator("body > .print-sheet > .slip")).toContainText(school === A ? "City Grammar" : "Al-Noor");
    const token = (await (await login(school, s.username, s.password)).json()).access_token;
    await ok("POST", school, "/auth/change-password", { current_password: s.password, new_password: OWN }, token);
    const now = (await (await login(school, s.username, OWN)).json()).access_token;
    expect(((await ok("GET", school, "/parent/children", undefined, now)) as { id: string }[]).map((x) => x.id)).toEqual([student[`s-${school}`]]);
  }
  for (const p of pages) await p.context().close();
});
