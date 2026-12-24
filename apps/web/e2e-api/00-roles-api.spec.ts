import { expect, test, type APIRequestContext } from "@playwright/test";

// M1 slice 2 QA: roles, permissions, branch-scoped roles, branches, academic sessions via the real HTTP API.
// Creates users/branches/sessions with a per-run suffix (the API has no delete); see docs/handoffs/m1-roles.md ## QA
// for the cleanup. Never changes the seeded users' passwords or roles.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const RUN = Date.now().toString(36);
const NEW_PW = "Temp-pass-QA-2026!x";

test.skip(!!process.env.API_DOWN, "API is stopped");
test.describe.configure({ mode: "serial" });

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const cache = new Map<string, string>(); // seeded users only: the API rate-limits logins
async function login(request: APIRequestContext, slug: string, username: string, password = PW) {
  const key = `${slug}/${username}`;
  if (password === PW && cache.has(key)) return cache.get(key)!;
  const res = await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": slug }, data: { username, password } });
  expect(res.status(), `${slug}/${username} login`).toBe(200);
  const token = (await res.json()).access_token as string;
  if (password === PW) cache.set(key, token);
  return token;
}
const h = (slug: string, token: string) => ({ "X-Tenant": slug, Authorization: `Bearer ${token}` });
const get = (r: APIRequestContext, slug: string, t: string, p: string) => r.get(`${API}/api/v1${p}`, { headers: h(slug, t) });
const post = (r: APIRequestContext, slug: string, t: string, p: string, data: Json = {}) =>
  r.post(`${API}/api/v1${p}`, { headers: h(slug, t), data });
const patch = (r: APIRequestContext, slug: string, t: string, p: string, data: Json) =>
  r.patch(`${API}/api/v1${p}`, { headers: h(slug, t), data });
const put = (r: APIRequestContext, slug: string, t: string, p: string, data: Json) =>
  r.put(`${API}/api/v1${p}`, { headers: h(slug, t), data });

const S = "al-noor";
const state: { branchB?: string; main?: string; accountantRole?: string; branchUser?: string; branchUserId?: string } = {};

test("principal creates Branch B, a user, and assigns accountant scoped to Branch B", async ({ request }) => {
  const p = await login(request, S, "principal");
  const branches = (await (await get(request, S, p, "/branches")).json()) as Json[];
  state.main = branches.find((b) => b.is_main)!.id;
  const nb = await post(request, S, p, "/branches", { name: `Branch B ${RUN}`, address: "Test Road" });
  expect(nb.status()).toBe(201);
  state.branchB = (await nb.json()).id;

  const roles = (await (await get(request, S, p, "/roles")).json()) as Json[];
  // The seeded accountant role has no branches.view (by design), so a branch-scoped accountant who can also list
  // branches is a custom role: accountant permissions + branches.view.
  expect(roles.find((r) => r.key === "accountant")!.permissions).not.toContain("branches.view");
  const cr = await post(request, S, p, "/roles", {
    key: `qa_acc_${RUN}`, name: "QA branch accountant", permissions: ["fees.view", "fees.manage", "students.view", "branches.view"],
  });
  expect(cr.status()).toBe(201);
  state.accountantRole = (await cr.json()).id;

  state.branchUser = `qa-acc-${RUN}`;
  const u = await post(request, S, p, "/users", { username: state.branchUser, temporary_password: NEW_PW });
  expect(u.status()).toBe(201);
  const ub = await u.json();
  expect(JSON.stringify(ub)).not.toContain(NEW_PW);
  state.branchUserId = ub.id;
  expect(ub.must_change_password).toBe(true);

  const a = await post(request, S, p, `/users/${ub.id}/roles`, { role_id: state.accountantRole, branch_id: state.branchB });
  expect(a.status()).toBeLessThan(300);
});

test("branch accountant: must change password first, then sees only Branch B", async ({ request }) => {
  const tok0 = await login(request, S, state.branchUser!, NEW_PW);
  expect((await get(request, S, tok0, "/branches")).status()).toBe(403); // must-change blocked
  const ch = await post(request, S, tok0, "/auth/change-password", { current_password: NEW_PW, new_password: "Brand-new-QA-pass-77!" });
  expect(ch.status()).toBe(200);
  const tok = (await ch.json()).access_token as string;

  const me = (await (await get(request, S, tok, "/auth/me")).json()) as Json;
  expect(me.allowed_branch_ids).toEqual([state.branchB]);
  expect(me.permissions).toContain("fees.view");

  const list = (await (await get(request, S, tok, "/branches")).json()) as Json[];
  expect(list.map((b) => b.id)).toEqual([state.branchB]);
  expect((await get(request, S, tok, `/branches/${state.main}`)).status()).toBe(404);
  expect((await patch(request, S, tok, `/branches/${state.main}`, { name: "hacked" })).status()).toBe(403); // no branches.manage
  // school-wide areas
  for (const p of ["/users", "/roles", "/academic-sessions"]) expect((await get(request, S, tok, p)).status(), p).toBe(403);
  expect((await post(request, S, tok, "/branches", { name: "x" })).status()).toBe(403);
  expect((await post(request, S, tok, "/users", { username: "evil", temporary_password: "x" })).status()).toBe(403);
  // module placeholder: fees enabled in al-noor and permitted
  expect((await get(request, S, tok, "/fees")).status()).toBe(200);
  expect((await get(request, S, tok, "/attendance")).status()).toBe(403); // no attendance.view
});

test("escalation attempts are refused", async ({ request }) => {
  const acc = await login(request, S, "accountant-main");
  expect((await get(request, S, acc, "/branches")).status()).toBe(403); // seeded accountant has no branches.view
  const roles = (await (await get(request, S, await login(request, S, "principal"), "/roles")).json()) as Json[];
  const admin = roles.find((r) => r.key === "admin")!.id;
  // accountant-main has no users.* permissions at all
  expect((await post(request, S, acc, `/users/${state.branchUserId}/roles`, { role_id: admin, branch_id: null })).status()).toBe(403);
  // self-edit of own role by principal
  const p = await login(request, S, "principal");
  const users = (await (await get(request, S, p, "/users")).json()) as Json[];
  const me = users.find((u) => u.username === "principal")!;
  expect((await post(request, S, p, `/users/${me.id}/disable`)).status()).toBeGreaterThanOrEqual(400);
  expect((await post(request, S, p, `/users/${me.id}/roles`, { role_id: admin, branch_id: null })).status()).toBeGreaterThanOrEqual(400);
  // unknown permission key
  const bad = await post(request, S, p, "/roles", { key: `bad_${RUN}`, name: "Bad", permissions: ["nope.manage"] });
  expect(bad.status()).toBe(422);
  // admin role can't be edited / deleted
  expect((await put(request, S, p, `/roles/${admin}/permissions`, { permissions: [] })).status()).toBeGreaterThanOrEqual(400);
  expect((await request.delete(`${API}/api/v1/roles/${admin}`, { headers: h(S, p) })).status()).toBeGreaterThanOrEqual(400);
});

test("last admin cannot be disabled", async ({ request }) => {
  const p = await login(request, S, "principal");
  const users = (await (await get(request, S, p, "/users")).json()) as Json[];
  const admins = users.filter((u) => u.status === "active" && u.roles.some((r: Json) => r.role_key === "admin"));
  expect(admins.length).toBe(1);
  const res = await post(request, S, p, `/users/${admins[0].id}/disable`);
  expect(res.status()).toBeGreaterThanOrEqual(400);
  const again = await login(request, S, "admin"); // still works
  expect(again).toBeTruthy();
});

test("disabling a user ends their session; enabling restores login", async ({ request }) => {
  const p = await login(request, S, "principal");
  const tok = await login(request, S, state.branchUser!, "Brand-new-QA-pass-77!");
  expect((await get(request, S, tok, "/branches")).status()).toBe(200);
  expect((await post(request, S, p, `/users/${state.branchUserId}/disable`)).status()).toBeLessThan(300);
  expect((await get(request, S, tok, "/branches")).status()).toBe(401);
  const l = await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": S }, data: { username: state.branchUser, password: "Brand-new-QA-pass-77!" } });
  expect(l.status()).toBeGreaterThanOrEqual(400);
  expect((await post(request, S, p, `/users/${state.branchUserId}/enable`)).status()).toBeLessThan(300);
  await login(request, S, state.branchUser!, "Brand-new-QA-pass-77!");
});

test("two schools: same username/ids stay separate", async ({ request }) => {
  const a = await login(request, S, "principal");
  const c = await login(request, "city-grammar", "principal");
  const ua = (await (await get(request, S, a, "/users")).json()) as Json[];
  const uc = (await (await get(request, "city-grammar", c, "/users")).json()) as Json[];
  expect(ua.some((u) => u.username === state.branchUser)).toBe(true);
  expect(uc.some((u) => u.username === state.branchUser)).toBe(false);
  const ids = new Set(ua.map((u) => u.id));
  expect(uc.every((u) => !ids.has(u.id))).toBe(true);
  // A's ids on school C: 404
  expect((await get(request, "city-grammar", c, `/users/${state.branchUserId}`)).status()).toBe(404);
  expect((await get(request, "city-grammar", c, `/branches/${state.branchB}`)).status()).toBe(404);
  expect((await post(request, "city-grammar", c, `/users/${state.branchUserId}/disable`)).status()).toBe(404);
  const rolesA = (await (await get(request, S, a, "/roles")).json()) as Json[];
  expect((await get(request, "city-grammar", c, `/roles/${rolesA[0].id}`)).status()).toBe(404);
  // A's token on C
  expect((await get(request, "city-grammar", a, "/users")).status()).toBe(401);
  // modules per school: fees off in city-grammar, announcements off in al-noor
  expect((await get(request, "city-grammar", c, "/fees")).status()).toBe(403); // module disabled
  expect((await get(request, S, a, "/announcements")).status()).toBe(403);
  expect((await get(request, "city-grammar", c, "/announcements")).status()).toBe(200);
  const me = (await (await get(request, S, a, "/auth/me")).json()) as Json;
  expect(me.permissions).not.toContain("announcements.view"); // disabled module -> no permission
});

test("teacher and parent only get what their role allows", async ({ request }) => {
  const par = await login(request, S, "parent");
  const meP = (await (await get(request, S, par, "/auth/me")).json()) as Json;
  expect(meP.permissions).toEqual([]);
  for (const p of ["/users", "/roles", "/branches", "/fees", "/students", "/attendance"]) expect((await get(request, S, par, p)).status(), p).toBe(403);

  // teacher must change password (seed): blocked until then, so use a fresh teacher user instead
  const pr = await login(request, S, "principal");
  const roles = (await (await get(request, S, pr, "/roles")).json()) as Json[];
  const tr = roles.find((r) => r.key === "teacher")!.id;
  const name = `qa-teacher-${RUN}`;
  const u = await (await post(request, S, pr, "/users", { username: name, temporary_password: NEW_PW })).json();
  expect((await post(request, S, pr, `/users/${u.id}/roles`, { role_id: tr, branch_id: null })).status()).toBeLessThan(300);
  const t0 = await login(request, S, name, NEW_PW);
  const ch = await post(request, S, t0, "/auth/change-password", { current_password: NEW_PW, new_password: "Teacher-QA-pass-77!" });
  const t = (await ch.json()).access_token as string;
  expect((await get(request, S, t, "/attendance")).status()).toBe(200);
  expect((await get(request, S, t, "/students")).status()).toBe(200);
  for (const p of ["/fees", "/users", "/roles", "/academic-sessions"]) expect((await get(request, S, t, p)).status(), p).toBe(403);
});

test("academic sessions keep exactly one current; bad dates and duplicate input handled", async ({ request }) => {
  const p = await login(request, S, "principal");
  // Later specs (attendance) need the school's own session current again, even if this test fails.
  const before = ((await (await get(request, S, p, "/academic-sessions")).json()) as Json[]).find((s) => s.is_current);
  try {
    const mk = async (name: string, cur: boolean) =>
      post(request, S, p, "/academic-sessions", { name, starts_on: "2031-04-01", ends_on: "2032-03-31", is_current: cur });
    const s1 = await (await mk(`QA ${RUN} one`, true)).json();
    const s2 = await (await mk(`QA ${RUN} two`, false)).json();
    expect((await post(request, S, p, `/academic-sessions/${s2.id}/set-current`)).status()).toBeLessThan(300);
    // double-click: concurrent set-current
    const both = await Promise.all([
      post(request, S, p, `/academic-sessions/${s1.id}/set-current`),
      post(request, S, p, `/academic-sessions/${s1.id}/set-current`),
    ]);
    for (const r of both) expect(r.status()).toBeLessThan(500);
    const list = (await (await get(request, S, p, "/academic-sessions")).json()) as Json[];
    expect(list.filter((s) => s.is_current).length).toBe(1);
    expect(list.find((s) => s.is_current)!.id).toBe(s1.id);
    const bad = await post(request, S, p, "/academic-sessions", { name: "Bad", starts_on: "2032-04-01", ends_on: "2031-03-31" });
    expect(bad.status()).toBeGreaterThanOrEqual(400);
    expect(bad.status()).toBeLessThan(500);
    // other school's list is separate
    const c = await login(request, "city-grammar", "principal");
    const lc = (await (await get(request, "city-grammar", c, "/academic-sessions")).json()) as Json[];
    expect(lc.some((s) => s.id === s1.id)).toBe(false);
  } finally {
    if (before) expect((await post(request, S, p, `/academic-sessions/${before.id}/set-current`)).status()).toBeLessThan(300);
  }
});

test("edge input: long and Urdu names, empty lists, double-click create", async ({ request }) => {
  const p = await login(request, S, "principal");
  const urdu = await post(request, S, p, "/branches", { name: `شاخ ${RUN} علی گڑھ`, address: "ماڈل ٹاؤن" });
  expect(urdu.status()).toBe(201);
  expect((await urdu.json()).name).toContain("علی");
  expect((await post(request, S, p, "/branches", { name: "x".repeat(201) })).status()).toBe(422);
  expect((await post(request, S, p, "/branches", { name: "" })).status()).toBe(422);
  const key = `dbl_${RUN}`;
  const rs = await Promise.all([1, 2].map(() => post(request, S, p, "/roles", { key, name: "Dbl", permissions: ["fees.view"] })));
  const codes = rs.map((r) => r.status()).sort();
  expect(codes[0]).toBe(201);
  expect(codes[1]).toBeGreaterThanOrEqual(400);
  expect(codes[1]).toBeLessThan(500);
  // same key allowed in another school
  const c = await login(request, "city-grammar", "principal");
  expect((await post(request, "city-grammar", c, "/roles", { key, name: "Dbl", permissions: [] })).status()).toBe(201);
  // no token / garbage token
  expect((await request.get(`${API}/api/v1/branches`, { headers: { "X-Tenant": S } })).status()).toBe(401);
  expect((await get(request, S, "garbage", "/branches")).status()).toBe(401);
});
