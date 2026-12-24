import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M2 QA: owner flow for academics core (al-noor admin): filters, edit + status, add section + class teacher,
// add staff, module off/on through the platform API, teacher masked data, same student name in two schools,
// double submit, Urdu and long names, lost session.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const RUN = Date.now().toString(36);
const NAME = `Hamza${RUN}`;

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function b32(s: string): Buffer {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s.replace(/=+$/, "")) bits += A.indexOf(c).toString(2).padStart(5, "0");
  const out: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function totp(): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", b32("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP")).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, "0");
}

async function signIn(page: Page, username: string, password = PW, school = "al-noor") {
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

async function login(request: APIRequestContext, tenant: string, username: string, password = PW) {
  const r = await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": tenant }, data: { username, password } });
  expect(r.status()).toBe(200);
  return { "X-Tenant": tenant, Authorization: `Bearer ${(await r.json()).access_token}` };
}

async function platformToken(request: APIRequestContext): Promise<Record<string, string>> {
  let res;
  for (let attempt = 0; attempt < 2; attempt++) {
    const s1 = await request.post(`${PLAT}/platform/v1/auth/login`, { data: { email: "super@fss.localhost", password: "fss-dev-super-2026" } });
  const ch = (await s1.json()).challenge_token;
    res = await request.post(`${PLAT}/platform/v1/auth/totp`, { data: { challenge_token: ch, code: totp() } });
    if (res.status() === 200) break;
    // a code is single-use: if another spec used this 30 s window, wait for the next one
    await new Promise((r) => setTimeout(r, 30_500 - (Date.now() % 30_000)));
  }
  expect(res!.status()).toBe(200);
  return { Authorization: `Bearer ${(await res!.json()).access_token}` };
}

async function get(request: APIRequestContext, h: Record<string, string>, path: string): Promise<Json> {
  const r = await request.get(`${API}/api/v1/students${path}`, { headers: h });
  expect(r.status(), path).toBe(200);
  return r.json();
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function addStudent(page: Page, first: string, last: string, phone: string, section?: string) {
  await page.goto("/admin/students/new");
  await page.getByLabel("First name").fill(first);
  await page.getByLabel("Last name").fill(last);
  if (section) await page.getByLabel("Class and section").selectOption({ label: section });
  await page.getByLabel("Guardian name", { exact: true }).fill("Imran Khan");
  await page.getByLabel("Phone").first().fill(phone);
}

test("list filters and search narrow the list", async ({ page, request }) => {
  const h = await login(request, "al-noor", "admin");
  const all = (await get(request, h, "?page_size=1")).total;
  await signIn(page, "admin");
  await page.goto("/admin/students");
  await expect(page.getByText(new RegExp(`of ${all} students`))).toBeVisible();
  await page.locator("select[name=section_id]").selectOption({ label: "Grade 5 - A" });
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/section_id=/);
  const secId = new URL(page.url()).searchParams.get("section_id")!;
  const inSection = (await get(request, h, `?section_id=${secId}&page_size=1`)).total;
  expect(inSection).toBeGreaterThan(0);
  expect(inSection).toBeLessThan(all);
  await expect(page.getByText(new RegExp(`of ${inSection} students`))).toBeVisible();
  const cards = page.locator("ul.md\\:hidden li");
  expect(await cards.filter({ hasText: "Grade 5-A" }).count()).toBe(await cards.count());
  await page.goto("/admin/students?status=alumni&q=zzzz-nobody");
  await expect(page.getByText("No student matches your search.")).toBeVisible();
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page.getByText(new RegExp(`of ${all} students`))).toBeVisible();
});

test("admin adds a student, edits the name, moves the class and changes the status", async ({ page, request }) => {
  await signIn(page, "admin");
  await addStudent(page, NAME, "Ahmed Khan", "0300 7770001", "Grade 5 - B");
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: `${NAME} Ahmed Khan` })).toBeVisible({ timeout: 15_000 });
  const id = page.url().split("/").pop()!.split("?")[0];
  const h = await login(request, "al-noor", "admin");

  await page.getByLabel("First name").fill(`${NAME}x`);
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("heading", { name: `${NAME}x Ahmed Khan` })).toBeVisible({ timeout: 15_000 });

  await page.getByLabel("Class and section").selectOption({ label: "Grade 6 - A" });
  await page.getByRole("button", { name: "Save class" }).click();
  await expect(page.locator("p").filter({ hasText: /^Grade 6 - A(Roll \d+)?$/ })).toBeVisible({ timeout: 15_000 });

  await page.getByRole("button", { name: "Mark as inactive" }).click();
  await page.getByRole("button", { name: "Tap again to confirm" }).click();
  await expect(page.getByRole("button", { name: "Mark as active" })).toBeVisible({ timeout: 15_000 });
  const saved = await get(request, h, `/${id}`);
  expect(saved.first_name).toBe(`${NAME}x`);
  expect(saved.status).toBe("inactive");
  expect(saved.enrollment.class_name).toBe("Grade 6");
});

test("admin adds a section, sets the class teacher, adds a staff member", async ({ page, request }) => {
  await signIn(page, "admin");
  await page.goto("/admin/academics");
  const SEC = `Q${RUN}`.slice(-6).toUpperCase();
  const details = page.locator("details").first();
  await details.locator("summary").click();
  await details.getByLabel("Section name").fill(SEC);
  await details.getByRole("button", { name: "Add section" }).click();
  const row = page.locator("li").filter({ hasText: SEC });
  await expect(row).toBeVisible({ timeout: 15_000 });

  await row.getByLabel("Class teacher").selectOption({ label: "Farhan Siddiqui" });
  await row.getByRole("button", { name: "Save", exact: true }).click();
  await expect(row.getByText("Saved.")).toBeVisible({ timeout: 15_000 });
  await expect(row.getByLabel("Class teacher").locator("option:checked")).toHaveText("Farhan Siddiqui"); // before any reload
  const h = await login(request, "al-noor", "admin");
  const section = async () => (await get(request, h, "/classes") as Json[]).flatMap((c) => c.sections).find((s: Json) => s.name === SEC);
  expect((await section())?.class_teacher_name).toBe("Farhan Siddiqui");
  await page.reload();
  await expect(row.getByLabel("Class teacher").locator("option:checked")).toHaveText("Farhan Siddiqui");
  expect(await noSideScroll(page)).toBe(true);

  // an empty section can be deleted again (two taps), which also keeps the dev data clean
  await row.getByRole("button", { name: "Delete section" }).click();
  await row.getByRole("button", { name: "Tap again to confirm" }).click();
  await expect(row).toHaveCount(0, { timeout: 15_000 });
  expect(await section()).toBeUndefined();

  const FN = `Bilal${RUN} Raza`;
  await page.goto("/admin/staff/new");
  await page.getByLabel("Full name").fill(FN);
  await page.getByRole("button", { name: "Add staff member" }).click();
  await expect(page).toHaveURL(/\/admin\/staff(\?.*)?$/, { timeout: 15_000 });
  await page.goto(`/admin/staff?q=${encodeURIComponent(FN)}`);
  await expect(page.getByText(FN)).toBeVisible();
  await page.getByRole("button", { name: "Mark as inactive" }).click();
  await page.getByRole("button", { name: "Tap again to confirm" }).click();
  await expect(page.getByRole("button", { name: "Mark as active" })).toBeVisible({ timeout: 15_000 });
});

test("the same student name in two schools stays separate", async ({ page, request }) => {
  const last = "Ahmed Khan";
  const first = `Twin${RUN}`;
  await signIn(page, "admin");
  await addStudent(page, first, last, "0300 7770002");
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: `${first} ${last}` })).toBeVisible({ timeout: 15_000 });
  const alNoorUrl = new URL(page.url()).pathname;

  await page.context().clearCookies();
  await signIn(page, "admin", PW, "city-grammar");
  await page.goto(`/admin/students?q=${first}`);
  await expect(page.getByText("No student matches your search.")).toBeVisible();
  await page.goto(alNoorUrl);
  await expect(page.getByText(`${first} ${last}`)).toHaveCount(0);
  await addStudent(page, first, last, "0300 7770003");
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: `${first} ${last}` })).toBeVisible({ timeout: 15_000 });

  for (const [school, phone] of [["al-noor", "7770002"], ["city-grammar", "7770003"]]) {
    const list = await get(request, await login(request, school, "admin"), `?q=${first}`);
    expect(list.total, school).toBe(1);
    expect(list.items[0].guardian_phone, school).toContain(phone);
  }
});

test("double-tap on Add student creates one record; Urdu and very long names fit at 360px", async ({ page, request }) => {
  const h = await login(request, "al-noor", "admin");
  await signIn(page, "admin");
  const dbl = `Dbl${RUN}`;
  await addStudent(page, dbl, "Ali", "0300 7770004");
  await page.getByRole("button", { name: "Add student" }).dblclick();
  await expect(page.getByRole("heading", { name: `${dbl} Ali` })).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(2000); // let a second submit, if any, reach the API
  expect((await get(request, h, `?q=${dbl}`)).total).toBe(1);

  const urdu = `محمد ${RUN}`;
  const long = "Muhammad Abdur Rahman bin Khalid Hussain Siddiqui Al Qureshi Hashmi Naqshbandi";
  await addStudent(page, urdu, long, "0300 7770005");
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: `${urdu} ${long}` })).toBeVisible({ timeout: 15_000 });
  expect(await noSideScroll(page), "detail").toBe(true);
  await page.goto(`/admin/students?q=${encodeURIComponent(urdu)}`);
  await expect(page.getByText(`${urdu} ${long}`).first()).toBeVisible();
  expect(await noSideScroll(page), "list").toBe(true);

  // wrong input is refused next to the field and nothing is saved
  await addStudent(page, `Bad${RUN}`, "Input", "abc");
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByText("Enter a valid phone number", { exact: false })).toBeVisible();
  expect((await get(request, h, `?q=Bad${RUN}`)).total).toBe(0);
});

test("QA-1: a long name without spaces must not widen the page at 360px", async ({ page }) => {
  await signIn(page, "admin");
  await addStudent(page, `Long${RUN}`, "Abdurrahman".repeat(10).slice(0, 100), "0300 7770006");
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: new RegExp(`^Long${RUN}`) })).toBeVisible({ timeout: 15_000 });
  expect(await noSideScroll(page)).toBe(true);
});

test("a lost session sends the user to the login page", async ({ page }) => {
  await signIn(page, "admin");
  await page.context().clearCookies();
  await page.goto("/admin/students");
  await expect(page).toHaveURL(/\/login/);
});

test("module students off: menus gone and API 403; on again: back", async ({ page, request }) => {
  const P = await platformToken(request);
  const schools = await (await request.get(`${PLAT}/platform/v1/schools?q=al-noor`, { headers: P })).json();
  const list = Array.isArray(schools) ? schools : schools.items;
  const id = list.find((s: Json) => s.slug === "al-noor").id;
  const hdr = await login(request, "al-noor", "admin");
  const links = ["Students", "Staff", "Classes and subjects"].map((name) => page.getByRole("link", { name, exact: true }).first());
  await signIn(page, "admin");
  await page.goto("/admin/students");
  for (const link of links) await expect(link).toBeAttached();
  try {
    expect((await request.put(`${PLAT}/platform/v1/schools/${id}/modules/students`, { headers: P, data: { enabled: false } })).status()).toBe(200);
    for (const p of ["", "/classes", "/staff"]) {
      expect((await request.get(`${API}/api/v1/students${p}`, { headers: hdr })).status(), p).toBe(403);
    }
    await page.goto("/admin/students");
    await expect(page.getByRole("heading", { name: "Students", exact: true })).toHaveCount(0);
    for (const link of links) await expect(link).toHaveCount(0);
    const me = await (await request.get(`${API}/api/v1/auth/me`, { headers: hdr })).json();
    expect(me.permissions.filter((x: string) => /^(students|staff|academics)\./.test(x))).toEqual([]);
  } finally {
    expect((await request.put(`${PLAT}/platform/v1/schools/${id}/modules/students`, { headers: P, data: { enabled: true } })).status()).toBe(200);
  }
  await page.goto("/admin/students");
  await expect(page.getByRole("heading", { name: "Students", exact: true })).toBeVisible();
  for (const link of links) await expect(link).toBeAttached();
});

test("teacher sees masked guardian data, other school sees none of al-noor's ids", async ({ request }) => {
  const adm = await login(request, "al-noor", "admin");
  const list = await (await request.get(`${API}/api/v1/students?page_size=5`, { headers: adm })).json();
  const sid = list.items[0].id;
  const cls = await (await request.get(`${API}/api/v1/students/classes`, { headers: adm })).json();
  const classId = cls[0].id;
  const secId = cls[0].sections[0].id;

  // fresh teacher (same approach as spec 09)
  const H = { "X-Tenant": "al-noor" };
  const T = `qa-t2-${RUN}`;
  const roles = await (await request.get(`${API}/api/v1/roles`, { headers: adm })).json();
  const u = await (await request.post(`${API}/api/v1/users`, { headers: adm, data: { username: T, temporary_password: "Temp-QA-pass-12345" } })).json();
  await request.post(`${API}/api/v1/users/${u.id}/roles`, { headers: adm, data: { role_id: roles.find((r: Json) => r.key === "teacher").id, branch_id: null } });
  const f = await (await request.post(`${API}/api/v1/auth/login`, { headers: H, data: { username: T, password: "Temp-QA-pass-12345" } })).json();
  await request.post(`${API}/api/v1/auth/change-password`, { headers: { ...H, Authorization: `Bearer ${f.access_token}` }, data: { current_password: "Temp-QA-pass-12345", new_password: "Teacher-QA-pass-78!" } });
  const th = await login(request, "al-noor", T, "Teacher-QA-pass-78!");

  const tl = await (await request.get(`${API}/api/v1/students?page_size=50`, { headers: th })).json();
  expect(tl.items.length).toBeGreaterThan(0);
  for (const s of tl.items) if (s.guardian_phone) expect(s.guardian_phone).toContain("*");
  const detail = JSON.stringify(await (await request.get(`${API}/api/v1/students/${sid}`, { headers: th })).json());
  expect(detail).toContain("*");
  expect((await request.post(`${API}/api/v1/students/classes`, { headers: th, data: { name: "Nope", branch_id: cls[0].branch_id } })).status()).toBe(403);
  // searching by a phone number only works for people who may manage students
  expect((await get(request, adm, "?q=7770001")).total).toBeGreaterThan(0);
  expect((await get(request, th, "?q=7770001")).total).toBe(0);

  // city-grammar: al-noor ids give 404, list shows none of al-noor's students
  const cg = await login(request, "city-grammar", "admin");
  for (const p of [`/students/${sid}`, `/students/classes/${classId}`, `/students/sections/${secId}`]) {
    expect((await request.get(`${API}/api/v1/students${p}`, { headers: cg })).status(), p).toBe(404);
  }
  const cgl = await (await request.get(`${API}/api/v1/students?page_size=200`, { headers: cg })).json();
  const ids = new Set(list.items.map((s: Json) => s.id));
  expect(cgl.items.filter((s: Json) => ids.has(s.id))).toEqual([]);
  expect((await request.put(`${API}/api/v1/students/${sid}/status`, { headers: cg, data: { status: "inactive" } })).status()).toBe(404);
});
