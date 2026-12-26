import { execSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// QA for M3 leave requests, the edges spec 41 leaves out. Changes flags, a module, the school's timezone, the
// current session and adds people in both seed schools: THROWAWAY database only.
// QA_PSQL = a superuser psql command. FAKE_PUSH (optional) = the fake push service of e2e-api/fake-push.

const PW = "fss-dev-pass-2026";
const OWN = "Parent-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const FAKE = process.env.FAKE_PUSH ?? "";
const A = "al-noor";
const C = "city-grammar";
const RUN = Date.now().toString(36);
const PHONE = `0355${String(Date.now()).slice(-7)}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
const admins: Record<string, string> = {};
const today: Record<string, string> = {};

async function raw(school: string, method: string, path: string, data?: unknown, token = admins[school]) {
  return api.fetch(`${API}/api/v1${path}`, { method, data, headers: { "X-Tenant": school, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
}
async function call(school: string, method: string, path: string, data?: unknown, token = admins[school]) {
  const res = await raw(school, method, path, data, token);
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const status = async (school: string, method: string, path: string, data: unknown, token: string) => (await raw(school, method, path, data, token)).status();
const login = async (school: string, username: string, password = OWN) => (await call(school, "POST", "/auth/login", { username, password }, "")).access_token as string;

function sql(school: string, statement: string): string {
  const input = `\\o /dev/null\nSET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${school}';\n\\o\n${statement}\n`;
  return execSync(`${PSQL} -v ON_ERROR_STOP=1 -tAq`, { input }).toString().trim();
}
const tenant = "current_setting('app.tenant_id')::uuid";
const flag = (school: string, key: string, on: boolean) =>
  sql(
    school,
    on
      ? `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${key}' AND stage = 'off'; INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT ${tenant}, '${key}' ON CONFLICT DO NOTHING;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = '${key}' AND tenant_id = ${tenant};`,
  );
const clear = (school: string) => sql(school, `DELETE FROM student_leave_requests WHERE tenant_id = ${tenant};`);
const day = (from: number, school = A) => new Date(Date.parse(`${today[school]}T00:00:00Z`) + from * 86_400_000).toISOString().slice(0, 10);

// ---- people ----

type Kid = { id: string; first: string; enrollment: string; guardians: string[] };
type Parent = { username: string; token: string };
type Teacher = { user: string; staff: string; token: string; username: string };

const mainBranch = async (school: string) => (await call(school, "GET", "/branches")).find((b: { is_main: boolean }) => b.is_main).id as string;

async function newSection(school: string, label: string) {
  const branch = await mainBranch(school);
  const klass = await call(school, "POST", "/students/classes", { name: `${label} ${RUN}`, level_order: 70, branch_id: branch });
  return (await call(school, "POST", "/students/sections", { name: "A", class_id: klass.id })).id as string;
}
let roll = 0;
async function student(school: string, section: string, first: string, extra: Record<string, unknown> = {}): Promise<Kid> {
  const s = await call(school, "POST", "/students", {
    first_name: first, last_name: RUN, branch_id: await mainBranch(school), section_id: section, roll_no: ++roll,
    guardians: [{ first_name: `Father of ${first}`, last_name: RUN, relation: "father" }],
    ...extra,
  });
  const sheet = await call(school, "GET", `/attendance/sections/${section}`);
  return { id: s.id, first, enrollment: sheet.students.find((x: { student_id: string }) => x.student_id === s.id).enrollment_id, guardians: s.guardians.map((g: { id: string }) => g.id) };
}
async function parent(school: string, guardian: string, username: string): Promise<Parent> {
  const temporary = (await call(school, "POST", `/students/guardians/${guardian}/login`, { username })).temporary_password as string;
  await call(school, "POST", "/auth/change-password", { current_password: temporary, new_password: OWN }, await login(school, username, temporary));
  return { username, token: await login(school, username) };
}
async function staffUser(school: string, username: string, roleId: string, branch: string | null = null) {
  const user = await call(school, "POST", "/users", { username, temporary_password: "Temp-leave-pass-12345" });
  await call(school, "POST", `/users/${user.id}/roles`, { role_id: roleId, branch_id: branch });
  await call(school, "POST", "/auth/change-password", { current_password: "Temp-leave-pass-12345", new_password: OWN }, await login(school, username, "Temp-leave-pass-12345"));
  return user.id as string;
}
const roleId = async (school: string, key: string) => ((await call(school, "GET", "/roles")) as { id: string; key: string }[]).find((r) => r.key === key)!.id;
async function teacher(school: string, username: string, section: string, extra: Record<string, unknown> = {}): Promise<Teacher> {
  const user = await staffUser(school, username, await roleId(school, "teacher"));
  const staff = await call(school, "POST", "/students/staff", { name: `T ${username}`, branch_id: await mainBranch(school), user_id: user, ...extra });
  await call(school, "PUT", `/students/sections/${section}/class-teacher`, { staff_id: staff.id });
  return { user, staff: staff.id, token: await login(school, username), username };
}

// ---- leave ----

type Mine = { id: string; status: string; note: string | null; can_withdraw: boolean; reason: string };
type Req = { id: string; student_id: string; status: string; version: number; can_decide: boolean; own_child: boolean; reason: string };
const ask = (p: Parent, kid: Kid, from: number, to: number, reason = "family matter", school = A) =>
  raw(school, "POST", `/parent/children/${kid.id}/leave-requests`, { from_date: day(from, school), to_date: day(to, school), reason }, p.token);
async function asked(p: Parent, kid: Kid, from: number, to: number, reason = "family matter", school = A): Promise<Mine> {
  const res = await ask(p, kid, from, to, reason, school);
  expect(res.status(), await res.text()).toBe(201);
  return res.json();
}
const mine = (p: Parent, kid: Kid, school = A) => call(school, "GET", `/parent/children/${kid.id}/leave-requests?page_size=50`, undefined, p.token);
const withdrawIt = (p: Parent, kid: Kid, id: string, school = A) => raw(school, "POST", `/parent/children/${kid.id}/leave-requests/${id}/withdraw`, undefined, p.token);
const list = async (token: string, school = A): Promise<{ items: Req[]; waiting: number; total: number }> => call(school, "GET", "/attendance/leave-requests?page_size=200", undefined, token);
const find = async (id: string, token = admins[A], school = A) => (await list(token, school)).items.find((r) => r.id === id);
const decide = (token: string, id: string, decision: "approved" | "rejected", version: number, school = A, note = "Exams that day") =>
  raw(school, "PUT", `/attendance/leave-requests/${id}/decision`, { decision, version, ...(decision === "rejected" ? { note } : {}) }, token);
const sheetRow = async (section: string, kid: Kid, school = A) =>
  ((await call(school, "GET", `/attendance/sections/${section}`)).students as { student_id: string; status: string | null; leave: string | null }[]).find((s) => s.student_id === kid.id)!;
/** The whole class is saved at once: the others keep their mark, or are Present. */
async function save(section: string, marks: [Kid, string][], school = A) {
  const sheet = (await call(school, "GET", `/attendance/sections/${section}`)).students as { enrollment_id: string; status: string | null }[];
  const wanted = new Map(marks.map(([k, s]) => [k.enrollment, s]));
  return call(school, "PUT", `/attendance/sections/${section}`, {
    date: today[school],
    records: sheet.map((s) => ({ enrollment_id: s.enrollment_id, status: wanted.get(s.enrollment_id) ?? s.status ?? "P" })),
  });
}

let sec1 = "";
let sec2 = "";
let t1: Teacher;
let t2: Teacher;
let ali: Kid, sara: Kid, other: Kid, ahmed: Kid, ahmedC: Kid;
let dad: Parent, mum: Parent, stranger: Parent, ahmedDad: Parent, ahmedDadC: Parent;
let secC = "";

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(240_000); // many argon2 sign-ins
  api = await playwright.request.newContext();
  for (const school of [A, C]) {
    admins[school] = await login(school, "admin", PW);
    flag(school, "parent_portal", true);
    flag(school, "leave_requests", true);
    clear(school);
    today[school] = (await call(school, "GET", "/attendance/sections")).today;
  }
  sec1 = await newSection(A, "Edge one");
  sec2 = await newSection(A, "Edge two");
  secC = await newSection(C, "Edge one");
  t1 = await teacher(A, `lv2-t1-${RUN}`, sec1);
  t2 = await teacher(A, `lv2-t2-${RUN}`, sec2);

  // ali and sara are siblings with a father and a mother, each with their own login
  ali = await student(A, sec1, "Ali");
  const family = (await call(A, "GET", `/students/${ali.id}`)).family.id;
  sara = await student(A, sec1, "Sara", { family_id: family, guardians: [] });
  await call(A, "POST", `/students/${sara.id}/guardians/${ali.guardians[0]}`);
  const withMum = await call(A, "POST", `/students/${ali.id}/guardians`, { first_name: "Mother", last_name: RUN, relation: "mother" });
  const mumId = (withMum.guardians as { id: string }[]).find((g) => g.id !== ali.guardians[0])!.id;
  other = await student(A, sec1, "Other");
  dad = await parent(A, ali.guardians[0]!, `lv2-dad-${RUN}`);
  mum = await parent(A, mumId, `lv2-mum-${RUN}`);
  stranger = await parent(A, other.guardians[0]!, `lv2-str-${RUN}`);

  // the same names, phone and username in both schools
  const guardian = { first_name: "Imran", last_name: "Khan", relation: "father", phone: PHONE };
  ahmed = await student(A, sec1, "Ahmed Khan", { guardians: [guardian] });
  ahmedC = await student(C, secC, "Ahmed Khan", { guardians: [guardian] });
  ahmedDad = await parent(A, ahmed.guardians[0]!, `lv2-imran-${RUN}`);
  ahmedDadC = await parent(C, ahmedC.guardians[0]!, `lv2-imran-${RUN}`);
});

test.afterAll(async () => {
  for (const school of [A, C]) {
    flag(school, "parent_portal", true);
    flag(school, "leave_requests", true);
    sql(school, `UPDATE tenant_modules SET enabled = true WHERE tenant_id = ${tenant} AND module_key = 'attendance';`);
    sql(school, `UPDATE tenants SET timezone = 'Asia/Karachi' WHERE slug = '${school}';`);
    clear(school);
  }
  await api.dispose();
});

test("siblings and second guardian: shared requests; anyone else's child is 404", async () => {
  const made = await asked(dad, ali, 1, 2, "Dad asked");
  const seen = await mine(mum, ali);
  expect(seen.items.map((i: Mine) => i.reason)).toEqual(["Dad asked"]);
  expect((await mine(dad, sara)).items).toEqual([]);
  // mum is linked to ali only, not to the sister
  expect(await status(A, "GET", `/parent/children/${sara.id}/leave-requests`, undefined, mum.token)).toBe(404);
  expect((await ask(mum, sara, 1, 1)).status()).toBe(404);
  for (const kid of [ali, sara]) {
    expect(await status(A, "GET", `/parent/children/${kid.id}/leave-requests`, undefined, stranger.token)).toBe(404);
    expect((await ask(stranger, kid, 9, 9)).status()).toBe(404);
  }
  expect((await withdrawIt(stranger, ali, made.id)).status()).toBe(404);
  // another child's request under one's own child, and under the sibling
  expect((await withdrawIt(stranger, other, made.id)).status()).toBe(404);
  expect((await withdrawIt(dad, sara, made.id)).status()).toBe(404);
  // roles do not cross
  expect(await status(A, "GET", "/attendance/leave-requests", undefined, dad.token)).toBe(403);
  expect((await decide(dad.token, made.id, "approved", 1)).status()).toBe(403);
  expect(await status(A, "GET", `/parent/children/${ali.id}/leave-requests`, undefined, t1.token)).toBe(403);
  // the other guardian withdraws
  expect((await withdrawIt(mum, ali, made.id)).status()).toBe(200);
  expect((await withdrawIt(dad, ali, made.id)).status()).toBe(200); // repeating is safe
  expect((await mine(dad, ali)).items[0].status).toBe("withdrawn");
  expect((await decide(admins[A]!, made.id, "approved", 2)).status()).toBe(409);
});

test("limits: days back and ahead, length, texts, 5 waiting, 10 a day", async () => {
  clear(A);
  const karachi = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
  expect(today[A]).toBe(karachi);
  expect((await ask(dad, ali, -4, -4)).status()).toBe(422);
  expect((await ask(dad, ali, 61, 61)).status()).toBe(422);
  expect((await ask(dad, ali, 0, 30)).status()).toBe(422); // 31 days
  expect((await ask(dad, ali, 2, 1)).status()).toBe(422);
  expect((await ask(dad, ali, 1, 1, "  ab  ")).status()).toBe(422);
  expect((await ask(dad, ali, 1, 1, "x".repeat(501))).status()).toBe(422);
  expect((await mine(dad, ali)).total).toBe(0);
  await asked(dad, ali, -3, -3, "x".repeat(500));
  await asked(dad, ali, 60, 60, "abc");
  await asked(dad, ali, 1, 30, "بخار ہے، ڈاکٹر نے آرام کا کہا ہے"); // 30 days, Urdu
  await asked(dad, ali, 40, 40);
  await asked(dad, ali, 42, 42);
  const sixth = await ask(dad, ali, 44, 44);
  expect(sixth.status()).toBe(409);
  // the login's 10 a day: 5 so far, 5 more for the sister, then none, whatever became of the earlier ones
  for (let i = 0; i < 5; i++) await asked(dad, sara, i * 2, i * 2);
  const first = (await mine(dad, sara)).items[0] as Mine;
  expect((await withdrawIt(dad, sara, first.id)).status()).toBe(200);
  expect((await ask(dad, sara, 50, 50)).status()).toBe(429);
  expect((await ask(stranger, other, 1, 1)).status()).toBe(201); // another login is not affected
});

test("overlaps, one at a time and in parallel", async () => {
  clear(A);
  const same = await Promise.all([dad, mum, dad, mum, dad, mum].map((p) => ask(p, ali, 3, 5)));
  expect(same.map((r) => r.status()).sort()).toEqual([201, 409, 409, 409, 409, 409]);
  const crossing = await Promise.all([ask(dad, ali, 10, 12), ask(mum, ali, 12, 14), ask(dad, ali, 8, 10)]);
  const codes = crossing.map((r) => r.status());
  expect(codes.filter((c) => c === 201).length).toBeGreaterThanOrEqual(1);
  const kept = ((await mine(dad, ali)).items as { from_date: string; to_date: string }[]).sort((a, b) => a.from_date.localeCompare(b.from_date));
  for (let i = 1; i < kept.length; i++) expect(kept[i]!.from_date > kept[i - 1]!.to_date).toBe(true);
  // a rejected request frees its days; approving it again over a newer one is refused
  const old = await asked(dad, sara, 3, 4, "first");
  expect((await decide(admins[A]!, old.id, "rejected", 1)).status()).toBe(200);
  const newer = await asked(dad, sara, 4, 5, "second");
  const back = await decide(admins[A]!, old.id, "approved", 2);
  expect(back.status()).toBe(409);
  expect((await find(old.id))!.status).toBe("rejected");
  expect((await find(newer.id))!.status).toBe("pending");
});

test("two people deciding at once, and withdraw against approve", async () => {
  clear(A);
  for (let i = 0; i < 4; i++) {
    const made = await asked(dad, ali, i * 2, i * 2);
    const both = await Promise.all([decide(t1.token, made.id, "approved", 1), decide(admins[A]!, made.id, "rejected", 1)]);
    expect(both.map((r) => r.status()).sort()).toEqual([200, 409]);
    const winner = await both.find((r) => r.status() === 200)!.json();
    expect(await find(made.id)).toMatchObject({ status: winner.status, version: 2 });
    clear(A);
  }
  // the parent withdraws while the school approves: never "approved over a withdrawal"
  for (let i = 0; i < 4; i++) {
    const made = await asked(mum, ali, 20 + i, 20 + i);
    const [w, d] = await Promise.all([withdrawIt(mum, ali, made.id), decide(t1.token, made.id, "approved", 1)]);
    expect(w.status()).toBe(200);
    expect([200, 409]).toContain(d.status());
    expect((await find(made.id))!.status).toBe("withdrawn");
  }
});

test("a decision never changes a saved mark; changed decision, withdraw, first day", async () => {
  clear(A);
  await save(sec1, [[ali, "P"]]);
  const stamp = () => sql(A, `SELECT status || '/' || updated_at FROM student_attendance WHERE enrollment_id = '${ali.enrollment}' AND date = '${today[A]}';`);
  const before = stamp();
  const made = await asked(dad, ali, 0, 1, "today and tomorrow");
  expect(await sheetRow(sec1, ali)).toMatchObject({ status: "P", leave: "pending" });
  expect((await decide(t1.token, made.id, "approved", 1)).status()).toBe(200);
  expect(await sheetRow(sec1, ali)).toMatchObject({ status: "P", leave: "approved" });
  expect((await decide(t1.token, made.id, "rejected", 2)).status()).toBe(200);
  expect(await sheetRow(sec1, ali)).toMatchObject({ status: "P", leave: null });
  expect((await mine(dad, ali)).items[0]).toMatchObject({ status: "rejected", note: "Exams that day", can_withdraw: false });
  expect((await withdrawIt(dad, ali, made.id)).status()).toBe(409);
  expect((await decide(t1.token, made.id, "approved", 3)).status()).toBe(200);
  // approved and today is its first day: still withdrawable
  expect((await mine(dad, ali)).items[0]).toMatchObject({ status: "approved", note: null, can_withdraw: true });
  expect((await withdrawIt(dad, ali, made.id)).status()).toBe(200);
  expect(await sheetRow(sec1, ali)).toMatchObject({ status: "P", leave: null });
  expect(stamp()).toBe(before);
  // after the first day it is too late
  const started = await asked(dad, sara, -1, 1);
  expect((await decide(t1.token, started.id, "approved", 1)).status()).toBe(200);
  expect((await mine(dad, sara)).items[0].can_withdraw).toBe(false);
  expect((await withdrawIt(dad, sara, started.id)).status()).toBe(409);
});

test("two schools with the same names, phone and username", async () => {
  const a = await asked(ahmedDad, ahmed, 1, 1, "Al Noor reason", A);
  const c = await asked(ahmedDadC, ahmedC, 1, 1, "City reason", C);
  for (const [school, own, theirs, token] of [[A, a, c, admins[A]!], [C, c, a, admins[C]!]] as const) {
    const all = await list(token, school);
    expect(all.items.map((r) => r.id)).toContain(own.id);
    expect(all.items.map((r) => r.id)).not.toContain(theirs.id);
    expect((await decide(token, theirs.id, "approved", 1, school)).status()).toBe(404);
  }
  expect((await mine(ahmedDad, ahmed, A)).items.map((i: Mine) => i.reason)).toEqual(["Al Noor reason"]);
  expect(await status(A, "GET", `/parent/children/${ahmedC.id}/leave-requests`, undefined, ahmedDad.token)).toBe(404);
  expect(await status(C, "GET", `/parent/children/${ahmed.id}/leave-requests`, undefined, ahmedDadC.token)).toBe(404);
  expect(await status(C, "GET", `/parent/children/${ahmedC.id}/leave-requests`, undefined, ahmedDad.token)).toBe(401);
  expect(await status(C, "GET", "/attendance/leave-requests", undefined, admins[A]!)).toBe(401);
});

test("own child with a separate parent login: phone or CNIC, never a placeholder", async () => {
  clear(A);
  const local = `0345${String(Date.now()).slice(-7)}`;
  const spaced = `+92 ${local.slice(1, 4)} ${local.slice(4)}`;
  const cnic = `35202-${String(Date.now()).slice(-7)}-1`;
  const cases: { name: string; guardian: Record<string, string>; staff: Record<string, string>; own: boolean }[] = [
    { name: "Phone", guardian: { phone: local }, staff: { phone: spaced }, own: true },
    { name: "Cnic", guardian: { cnic }, staff: { cnic: cnic.replaceAll("-", "") }, own: true },
    { name: "Zero", guardian: { phone: "0" }, staff: { phone: "0" }, own: false },
    { name: "Zeros", guardian: { phone: "00000000000" }, staff: { phone: "00000000000" }, own: false },
    { name: "Nocnic", guardian: { cnic: "00000-0000000-0" }, staff: { cnic: "0000000000000" }, own: false },
    { name: "Dash", guardian: { phone: "-" }, staff: { phone: "-" }, own: false },
  ];
  for (const [i, c] of cases.entries()) {
    const section = await newSection(A, `Own ${c.name}`);
    const t = await teacher(A, `lv2-own${i}-${RUN}`, section, c.staff);
    const kid = await student(A, section, `Own ${c.name}`, { guardians: [{ first_name: c.name, last_name: RUN, relation: "mother", ...c.guardian }] });
    const p = await parent(A, kid.guardians[0]!, `lv2-ownp${i}-${RUN}`);
    const made = await asked(p, kid, 1, 1);
    expect(await find(made.id, t.token), c.name).toMatchObject({ own_child: c.own, can_decide: !c.own });
    expect((await decide(t.token, made.id, "approved", 1)).status(), c.name).toBe(c.own ? 403 : 200);
    if (c.own) expect((await decide(admins[A]!, made.id, "approved", 1)).status(), c.name).toBe(200);
  }
});

test("section change, another branch's office, view-only, inactive child", async () => {
  clear(A);
  const mover = await student(A, sec1, "Mover");
  const p = await parent(A, mover.guardians[0]!, `lv2-mover-${RUN}`);
  const made = await asked(p, mover, 1, 2);
  expect(await find(made.id, t1.token)).toBeTruthy();
  expect(await find(made.id, t2.token)).toBeUndefined();
  expect((await decide(t2.token, made.id, "approved", 1)).status()).toBe(404);
  await call(A, "PUT", `/students/${mover.id}/enrollment`, { section_id: sec2 });
  expect(await find(made.id, t1.token)).toBeUndefined();
  expect((await decide(t1.token, made.id, "approved", 1)).status()).toBe(404);
  expect(await find(made.id, t2.token)).toMatchObject({ can_decide: true });

  // office of the other branch sees nothing of this one; view-only reads and cannot decide
  const branches = (await call(A, "GET", "/branches")) as { id: string; is_main: boolean }[];
  const otherBranch = branches.find((b) => !b.is_main)!.id;
  await staffUser(A, `lv2-br-${RUN}`, await roleId(A, "principal"), otherBranch);
  const otherOffice = await login(A, `lv2-br-${RUN}`);
  expect((await list(otherOffice)).items.filter((r) => r.id === made.id)).toEqual([]);
  expect((await decide(otherOffice, made.id, "approved", 1)).status()).toBe(404);
  const viewRole = await call(A, "POST", "/roles", { key: `lv2_view_${RUN}`, name: `View ${RUN}`, permissions: ["attendance.view", "academics.view", "academics.manage"] });
  await staffUser(A, `lv2-view-${RUN}`, viewRole.id);
  const viewer = await login(A, `lv2-view-${RUN}`);
  expect(await find(made.id, viewer)).toMatchObject({ can_decide: false });
  expect((await decide(viewer, made.id, "approved", 1)).status()).toBe(403);

  await call(A, "PUT", `/students/${mover.id}/status`, { status: "inactive" });
  const seen = await mine(p, mover);
  expect(seen).toMatchObject({ can_request: false, earliest: null, latest: null });
  expect(seen.items[0]).toMatchObject({ can_withdraw: false, status: "pending" });
  expect((await ask(p, mover, 9, 9)).status()).toBe(409);
  expect((await withdrawIt(p, mover, made.id)).status()).toBe(409);
  expect((await decide(admins[A]!, made.id, "approved", 1)).status()).toBe(409);
  await call(A, "PUT", `/students/${mover.id}/status`, { status: "active" });
  expect((await decide(admins[A]!, made.id, "approved", 1)).status()).toBe(200);
});

test("midnight: the school's own day decides today, the window and the daily count", async () => {
  clear(C);
  // two real zones 25 hours apart are always on different days
  const setZone = (zone: string) => sql(C, `UPDATE tenants SET timezone = '${zone}' WHERE slug = '${C}';`);
  const dayIn = (zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
  try {
    for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Karachi"]) {
      setZone(zone);
      const seen = await mine(ahmedDadC, ahmedC, C);
      expect(seen.today, zone).toBe(dayIn(zone));
      today[C] = seen.today;
      expect(seen.earliest, zone).toBe(day(-3, C));
      expect(seen.latest, zone).toBe(day(60, C));
    }
    // 10 made just before the school's midnight do not count today; made just after it they do
    const fill = (offset: string) =>
      sql(
        C,
        `SET session_replication_role = replica; DELETE FROM student_leave_requests WHERE tenant_id = ${tenant};
         INSERT INTO student_leave_requests (tenant_id, student_id, from_date, to_date, reason, status, created_at, updated_at, created_by, updated_by)
         SELECT ${tenant}, '${ahmedC.id}', DATE '${day(20, C)}', DATE '${day(20, C)}', 'old ' || n, 'withdrawn', at, at, u.id, u.id
         FROM generate_series(1, 10) n, users u, LATERAL (SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' ${offset} AS at) x
         WHERE u.username = 'lv2-imran-${RUN}' AND u.tenant_id = ${tenant};`,
      );
    fill("- interval '1 minute'");
    expect((await ask(ahmedDadC, ahmedC, 1, 1, "after midnight", C)).status()).toBe(201);
    fill("+ interval '1 second'");
    expect((await ask(ahmedDadC, ahmedC, 1, 1, "same day", C)).status()).toBe(429);
  } finally {
    setZone("Asia/Karachi");
    today[C] = (await call(C, "GET", "/attendance/sections")).today;
    clear(C);
  }
});

test("session change: old requests stay readable, nobody can ask or decide", async () => {
  clear(C);
  const made = await asked(ahmedDadC, ahmedC, 1, 1, "before the new year", C);
  const current = sql(C, `SELECT id FROM academic_sessions WHERE is_current AND tenant_id = ${tenant};`);
  const next = await call(C, "POST", "/academic-sessions", { name: `QA ${RUN}`, starts_on: day(-30, C), ends_on: day(300, C), is_current: true });
  try {
    const seen = await mine(ahmedDadC, ahmedC, C);
    expect(seen).toMatchObject({ can_request: false, total: 1 });
    expect(seen.items[0].can_withdraw).toBe(false);
    expect((await ask(ahmedDadC, ahmedC, 5, 5, "new year", C)).status()).toBe(409);
    expect((await withdrawIt(ahmedDadC, ahmedC, made.id, C)).status()).toBe(409);
    expect(await find(made.id, admins[C]!, C)).toMatchObject({ can_decide: false });
    expect([404, 409]).toContain((await decide(admins[C]!, made.id, "approved", 1, C)).status());
  } finally {
    await call(C, "POST", `/academic-sessions/${current}/set-current`).catch(() => {
      sql(C, `UPDATE academic_sessions SET is_current = false WHERE id = '${next.id}'; UPDATE academic_sessions SET is_current = true WHERE id = '${current}';`);
    });
  }
  expect((await decide(admins[C]!, made.id, "approved", 1, C)).status()).toBe(200);
});

test("flags and module off: parent and school refused, the sheet says nothing", async () => {
  clear(A);
  const made = await asked(dad, ali, 1, 1);
  const off: [string, () => void, () => void][] = [
    ["leave_requests", () => flag(A, "leave_requests", false), () => flag(A, "leave_requests", true)],
    ["parent_portal", () => flag(A, "parent_portal", false), () => flag(A, "parent_portal", true)],
    [
      "attendance",
      () => sql(A, `UPDATE tenant_modules SET enabled = false WHERE tenant_id = ${tenant} AND module_key = 'attendance';`),
      () => sql(A, `UPDATE tenant_modules SET enabled = true WHERE tenant_id = ${tenant} AND module_key = 'attendance';`),
    ],
  ];
  for (const [name, turnOff, turnOn] of off) {
    turnOff();
    try {
      expect(await status(A, "GET", `/parent/children/${ali.id}/leave-requests`, undefined, dad.token), name).toBe(403);
      expect((await ask(dad, ali, 3, 3)).status(), name).toBe(403);
      expect((await withdrawIt(dad, ali, made.id)).status(), name).toBe(403);
      expect(await status(A, "GET", "/attendance/leave-requests", undefined, admins[A]!), name).toBe(403);
      expect((await decide(admins[A]!, made.id, "approved", 1)).status(), name).toBe(403);
      if (name !== "attendance") {
        const s = (await call(A, "GET", `/attendance/sections/${sec1}?date=${day(0)}`)).students as { leave: string | null }[];
        expect(s.filter((x) => x.leave !== null), name).toEqual([]);
      }
    } finally {
      turnOn();
    }
    expect((await mine(dad, ali)).items[0].status, name).toBe("pending"); // nothing was lost or changed
  }
});

test("alerts: leave tells nobody; absent corrected to leave sends the correction", async () => {
  test.skip(!FAKE, "needs the worker and the fake push service");
  clear(A);
  flag(A, "attendance_alerts", true);
  await call(A, "PUT", "/attendance/alerts/settings", { undo_minutes: 0 });
  const section = await newSection(A, "Alerts");
  const kid = await student(A, section, "Alert");
  const p = await parent(A, kid.guardians[0]!, `lv2-alert-${RUN}`);
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  await call(A, "PUT", "/parent/alerts/phone", { endpoint: `https://fcm.googleapis.com/fcm/send/${RUN}-leave`, p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") }, p.token);
  const hits = async () => ((await (await api.get(FAKE)).json()) as { path: string }[]).filter((h) => h.path === `/fcm/send/${RUN}-leave`).length;
  const rows = () => sql(A, `SELECT state || '/' || status || '/' || coalesce(sent_status, '-') FROM attendance_alerts WHERE student_id = '${kid.id}';`);

  const made = await asked(p, kid, 0, 0);
  expect((await decide(admins[A]!, made.id, "approved", 1)).status()).toBe(200);
  await save(section, [[kid, "LV"]]);
  expect(rows()).toBe("");
  await save(section, [[kid, "A"]]);
  await expect.poll(rows, { timeout: 120_000, intervals: [3000] }).toBe("sent/A/A");
  expect(await hits()).toBe(1);
  await save(section, [[kid, "LV"]]);
  await expect.poll(rows, { timeout: 120_000, intervals: [3000] }).toBe("sent/LV/LV");
  expect(await hits()).toBe(2);
  await call(A, "PUT", "/attendance/alerts/settings", { undo_minutes: 5 });
});

// ---- web ----

async function signIn(page: Page, username: string, password = OWN, school = A) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${school}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(home|parent|admin|teacher)$/, { timeout: 30_000 });
}

test("web: ask, approve, sheet, save, and the parent sees Leave in the month", async ({ page }) => {
  clear(A);
  const section = await newSection(A, "Flow");
  const t = await teacher(A, `lv2-flow-t-${RUN}`, section);
  const kid = await student(A, section, "Flow");
  const p = await parent(A, kid.guardians[0]!, `lv2-flow-p-${RUN}`);

  await signIn(page, p.username);
  await page.goto(`/parent/attendance/leave?child=${kid.id}`);
  await page.waitForLoadState("networkidle"); // the date limits are wired up by React
  const first = page.getByLabel("First day");
  const last = page.getByLabel("Last day");
  await expect(last).toHaveAttribute("min", day(-3));
  await first.fill(day(5));
  await expect(last).toHaveAttribute("min", day(5));
  await first.fill(day(0));
  await last.fill(day(0));
  await expect(last).toHaveAttribute("min", day(0));
  await page.getByLabel("Reason").fill("Flow reason");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByText("Sent. The school's answer will show below.")).toBeVisible();
  await expect(first).toHaveValue("");
  await expect(last).toHaveValue("");
  await expect(last).toHaveAttribute("min", day(-3)); // reset after sending

  await signIn(page, t.username);
  await page.goto("/teacher/attendance/leave");
  await page.getByRole("button", { name: `Approve: Flow ${RUN}` }).click();
  await expect(page.getByRole("status").filter({ hasText: `Approved: Flow ${RUN}` })).toBeVisible();
  await page.goto(`/teacher/attendance?section=${section}`);
  await expect(page.getByRole("button", { name: `Leave: Flow ${RUN}` })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Save attendance (1)" }).click();
  await expect(page.getByText("Attendance saved.")).toBeVisible();

  await signIn(page, p.username);
  await page.goto(`/parent/attendance?child=${kid.id}`);
  await expect(page.locator(`[data-date="${day(0)}"]`)).toHaveAttribute("aria-label", /: Leave$/);
  await expect(page.getByTestId("totals")).toContainText("Leave: 1");
});

test("web: a lost connection keeps buttons and note; sending again never writes twice", async ({ page }) => {
  clear(A);
  const one = await asked(dad, ali, 1, 1, "lost before");
  const two = await asked(dad, sara, 1, 1, "lost after");
  const card = (text: string) => page.getByTestId("leave-request").filter({ hasText: text });
  await signIn(page, t1.username);
  await page.goto("/teacher/attendance/leave");

  // never reached the server
  await card("lost before").getByRole("button", { name: /^Reject/ }).click();
  await page.getByLabel("Note for the parent").fill("Typed note stays");
  await page.context().setOffline(true);
  await card("lost before").getByRole("button", { name: "Reject request" }).click();
  await expect(card("lost before").getByRole("alert")).toContainText("may or may not have been saved");
  await expect(page.getByLabel("Note for the parent")).toHaveValue("Typed note stays");
  await page.context().setOffline(false);
  await card("lost before").getByRole("button", { name: "Reject request" }).click();
  await expect(card("lost before")).toContainText("School's note: Typed note stays");
  expect(await find(one.id)).toMatchObject({ status: "rejected", version: 2 });

  // saved, but the answer got lost
  await page.reload();
  await page.route("**/teacher/attendance/leave**", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort("connectionreset");
  });
  await card("lost after").getByRole("button", { name: /^Approve/ }).click();
  await expect(card("lost after").getByRole("alert")).toContainText("may or may not have been saved");
  expect(await find(two.id)).toMatchObject({ status: "approved", version: 2 });
  await page.unroute("**/teacher/attendance/leave**");
  await card("lost after").getByRole("button", { name: /^Approve/ }).click();
  await expect(card("lost after").getByRole("alert")).toContainText("already changed, so nothing was saved now");
  await card("lost after").getByRole("button", { name: "Reload the list" }).click();
  await expect(card("lost after")).toContainText("Approved");
  expect(await find(two.id)).toMatchObject({ status: "approved", version: 2 });
});
