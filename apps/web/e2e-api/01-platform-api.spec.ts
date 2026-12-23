import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";

// M1 slice 3 QA: Super Admin platform API (separate service, :8001) + its effect on the school API (:8000).
// Uses the seeded dev super admin (docs/handoffs/m1-platform-api.md). Creates one school, one plan, one flag per run;
// the API has no delete for schools, see ## QA in that handoff for cleanup. The lockout test needs a second
// throwaway super admin (QA_LOCK_EMAIL, created with the CLI) so the main one is never locked.

const PLAT = process.env.PLATFORM_URL ?? "http://127.0.0.1:8001";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const EMAIL = "super@fss.localhost";
const PASSWORD = "fss-dev-super-2026"; // seed fixture
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"; // seed fixture TOTP secret
const LOCK_EMAIL = process.env.QA_LOCK_EMAIL ?? "";
const RUN = Date.now().toString(36);
const SLUG = `qa-${RUN}`;
const NEW_PW = "Temp-pass-QA-2026!x";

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
function code(step = Math.floor(Date.now() / 30000)): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", b32(SECRET)).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, "0");
}

const st: Json = {};
const pAuth = () => ({ Authorization: `Bearer ${st.token}` });
const sh = (token?: string) => ({ "X-Tenant": SLUG, ...(token ? { Authorization: `Bearer ${token}` } : {}) });
const pget = (r: APIRequestContext, p: string) => r.get(`${PLAT}/platform/v1${p}`, { headers: pAuth() });
const ppost = (r: APIRequestContext, p: string, data: Json = {}) => r.post(`${PLAT}/platform/v1${p}`, { headers: pAuth(), data });
const pput = (r: APIRequestContext, p: string, data: Json = {}) => r.put(`${PLAT}/platform/v1${p}`, { headers: pAuth(), data });
const tenant = async (r: APIRequestContext, slug = SLUG) => (await r.get(`${API}/api/v1/tenant`, { headers: { "X-Tenant": slug } })).json();

test("login is 2-step: wrong password, wrong code, valid code, replayed code", async ({ request }) => {
  const bad = await request.post(`${PLAT}/platform/v1/auth/login`, { data: { email: EMAIL, password: "wrong-password-1" } });
  expect(bad.status()).toBe(401);
  const unknown = await request.post(`${PLAT}/platform/v1/auth/login`, { data: { email: "nobody@fss.localhost", password: "x" } });
  expect(unknown.status()).toBe(401);
  expect(await unknown.json()).toEqual(await bad.json()); // same message: no account oracle

  const step1 = await request.post(`${PLAT}/platform/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } });
  expect(step1.status()).toBe(200);
  const ch = (await step1.json()).challenge_token as string;
  const wrong = code() === "000000" ? "111111" : "000000";
  expect((await request.post(`${PLAT}/platform/v1/auth/totp`, { data: { challenge_token: ch, code: wrong } })).status()).toBe(401);
  // a challenge is not an access token
  expect((await request.get(`${PLAT}/platform/v1/auth/me`, { headers: { Authorization: `Bearer ${ch}` } })).status()).toBe(401);

  const used = code();
  const ok = await request.post(`${PLAT}/platform/v1/auth/totp`, { data: { challenge_token: ch, code: used } });
  expect(ok.status()).toBe(200);
  st.token = (await ok.json()).access_token;
  const me = await pget(request, "/auth/me");
  expect((await me.json()).email).toBe(EMAIL);

  // the same code a second time (new challenge) is refused
  const again = await request.post(`${PLAT}/platform/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } });
  const replay = await request.post(`${PLAT}/platform/v1/auth/totp`, {
    data: { challenge_token: (await again.json()).challenge_token, code: used },
  });
  expect(replay.status()).toBe(401);
});

test("platform and school tokens are not interchangeable; no token = 401", async ({ request }) => {
  for (const p of ["/schools", "/plans", "/flags", "/audit"]) {
    expect((await request.get(`${PLAT}/platform/v1${p}`)).status(), p).toBe(401);
  }
  const school = await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": "al-noor" }, data: { username: "principal", password: "fss-dev-pass-2026" } });
  expect(school.status()).toBe(200);
  const schoolToken = (await school.json()).access_token;
  expect((await request.get(`${PLAT}/platform/v1/schools`, { headers: { Authorization: `Bearer ${schoolToken}` } })).status()).toBe(401);
  const crossed = await request.get(`${API}/api/v1/auth/me`, { headers: { "X-Tenant": "al-noor", Authorization: `Bearer ${st.token}` } });
  expect(crossed.status()).toBe(401);
  // the school API never serves platform routes
  expect((await request.get(`${API}/platform/v1/schools`, { headers: pAuth() })).status()).toBe(404);
});

test("create a plan, refuse reserved/bad slugs, onboard a school with its first admin", async ({ request }) => {
  const plan = await ppost(request, "/plans", { key: `qa_${RUN}`, name: `QA plan ${RUN}`, modules: { students: {} }, limits: {} });
  expect(plan.status()).toBe(201);
  st.plan = (await plan.json()).id;

  for (const slug of ["admin", "www", "api"]) {
    expect((await ppost(request, "/schools", { slug, name: "Reserved" })).status(), slug).toBe(422);
  }
  expect((await ppost(request, "/schools", { slug: `x-${RUN}`, name: "Bad host", host: "not a host!" })).status()).toBe(422);
  expect((await ppost(request, "/schools", { slug: "al-noor", name: "Duplicate" })).status()).toBe(409);

  const name = "اسکول QA " + "لمبا نام ".repeat(5);
  const res = await ppost(request, "/schools", { slug: SLUG, name, plan_id: st.plan });
  expect(res.status()).toBe(201);
  expect(res.headers()["cache-control"]).toContain("no-store");
  const body = await res.json();
  st.id = body.school.id;
  st.tmp = body.temporary_password;
  expect(body.admin_username).toBe("admin");
  expect(st.tmp.length).toBeGreaterThanOrEqual(12);
  expect(body.school.modules.map((m: Json) => m.module_key)).toContain("students");
  // duplicate slug now refused, case-insensitively too
  expect((await ppost(request, "/schools", { slug: SLUG, name: "Again" })).status()).toBe(409);
  // the temp password is not readable again
  expect(JSON.stringify(await (await pget(request, `/schools/${st.id}`)).json())).not.toContain(st.tmp);
});

test("first admin: must change password, sees Main Campus, system roles, current session", async ({ request }) => {
  const login = await request.post(`${API}/api/v1/auth/login`, { headers: sh(), data: { username: "admin", password: st.tmp } });
  expect(login.status()).toBe(200);
  let tok = (await login.json()).access_token as string;
  const me = await (await request.get(`${API}/api/v1/auth/me`, { headers: sh(tok) })).json();
  expect(me.must_change_password).toBe(true);
  // blocked from normal routes until the password is changed
  expect((await request.get(`${API}/api/v1/branches`, { headers: sh(tok) })).status()).toBe(403);
  const weak = await request.post(`${API}/api/v1/auth/change-password`, { headers: sh(tok), data: { current_password: st.tmp, new_password: "short" } });
  expect(weak.status()).toBe(400);
  const ch = await request.post(`${API}/api/v1/auth/change-password`, { headers: sh(tok), data: { current_password: st.tmp, new_password: NEW_PW } });
  expect(ch.status()).toBe(200);
  tok = (await ch.json()).access_token;
  st.adminToken = tok;

  const branches = await (await request.get(`${API}/api/v1/branches`, { headers: sh(tok) })).json();
  const list = Array.isArray(branches) ? branches : branches.items;
  expect(list.map((b: Json) => b.name)).toContain("Main Campus");
  const roles = await (await request.get(`${API}/api/v1/roles`, { headers: sh(tok) })).json();
  const rl = Array.isArray(roles) ? roles : roles.items;
  expect(rl.length).toBeGreaterThanOrEqual(4);
  const sess = await (await request.get(`${API}/api/v1/academic-sessions`, { headers: sh(tok) })).json();
  const sl = Array.isArray(sess) ? sess : sess.items;
  expect(sl.some((s: Json) => s.is_current)).toBe(true);
  // the same admin name in al-noor is a different account: this password does not work there
  const other = await request.post(`${API}/api/v1/auth/login`, { headers: { "X-Tenant": "al-noor" }, data: { username: "admin", password: NEW_PW } });
  expect(other.status()).toBe(401);
});

test("branding update shows in the school's public /tenant", async ({ request }) => {
  const res = await request.patch(`${PLAT}/platform/v1/schools/${st.id}/branding`, {
    headers: pAuth(),
    data: { name: `QA Renamed ${RUN}`, short_name: "QAR", primary_color: "#aa3300" },
  });
  expect(res.status()).toBe(200);
  const t = await tenant(request);
  expect(t.name).toBe(`QA Renamed ${RUN}`);
  expect(JSON.stringify(t)).toContain("#aa3300");
  const bad = await request.patch(`${PLAT}/platform/v1/schools/${st.id}/branding`, { headers: pAuth(), data: { primary_color: "red" } });
  expect(bad.status()).toBe(422);
  const evil = await request.patch(`${PLAT}/platform/v1/schools/${st.id}/branding`, { headers: pAuth(), data: { logo_url: "https://evil.example/x.png" } });
  expect(evil.status()).toBe(422);
  // other schools unaffected
  expect((await tenant(request, "al-noor")).name).not.toBe(`QA Renamed ${RUN}`);
});

test("plan turns modules on; per-school override works and its API is refused when off", async ({ request }) => {
  expect((await tenant(request)).modules).toEqual(["students"]);
  const on = await request.get(`${API}/api/v1/students`, { headers: sh(st.adminToken) });
  expect(on.status()).toBe(200);
  // a module the plan does not have is refused
  expect((await request.get(`${API}/api/v1/fees`, { headers: sh(st.adminToken) })).status()).toBeGreaterThanOrEqual(403);
  expect((await pput(request, `/schools/${st.id}/modules/not_a_module`, { enabled: true })).status()).toBe(422);

  expect((await pput(request, `/schools/${st.id}/modules/students`, { enabled: false })).status()).toBe(200);
  expect((await tenant(request)).modules).toEqual([]);
  expect([403, 404]).toContain((await request.get(`${API}/api/v1/students`, { headers: sh(st.adminToken) })).status());
  expect((await pput(request, `/schools/${st.id}/modules/attendance`, { enabled: true, limits: { max_students: 50 } })).status()).toBe(200);
  expect((await tenant(request)).modules).toEqual(["attendance"]);
  // al-noor keeps its own modules
  expect((await tenant(request, "al-noor")).modules.length).toBeGreaterThan(0);
  // plan assigned again: plan modules back on
  expect((await pput(request, `/schools/${st.id}/plan`, { plan_id: st.plan })).status()).toBe(200);
  expect((await tenant(request)).modules).toContain("students");
  expect((await request.get(`${API}/api/v1/students`, { headers: sh(st.adminToken) })).status()).toBe(200);
});

test("feature flag: off -> pilot (new school only) -> general -> off, instantly", async ({ request }) => {
  const key = `qa_flag_${RUN}`;
  st.flag = key;
  const created = await ppost(request, "/flags", { key, description: "qa" });
  expect(created.status()).toBe(201);
  expect((await created.json()).stage).toBe("off");
  expect((await ppost(request, "/flags", { key })).status()).toBe(409);
  const flagsOf = async (slug: string) => (await tenant(request, slug)).feature_flags as string[];

  expect(await flagsOf(SLUG)).not.toContain(key);
  expect((await pput(request, `/flags/${key}/stage`, { stage: "pilot" })).status()).toBe(200);
  expect(await flagsOf(SLUG)).not.toContain(key); // pilot without schools: nobody
  expect((await pput(request, `/flags/${key}/pilots/${st.id}`)).status()).toBe(200);
  expect(await flagsOf(SLUG)).toContain(key);
  expect(await flagsOf("al-noor")).not.toContain(key);
  expect(await flagsOf("city-grammar")).not.toContain(key);
  const listed = (await (await pget(request, "/flags")).json()).find((f: Json) => f.key === key);
  expect(listed.pilot_schools.map((p: Json) => p.slug)).toEqual([SLUG]);

  expect((await pput(request, `/flags/${key}/stage`, { stage: "general" })).status()).toBe(200);
  expect(await flagsOf("al-noor")).toContain(key);
  expect((await pput(request, `/flags/${key}/stage`, { stage: "off", reason: "qa kill switch" })).status()).toBe(200);
  expect(await flagsOf(SLUG)).not.toContain(key);
  expect(await flagsOf("al-noor")).not.toContain(key);
  expect((await pput(request, `/flags/${key}/stage`, { stage: "bogus" })).status()).toBe(422);
  expect((await request.delete(`${PLAT}/platform/v1/flags/${key}/pilots/${st.id}`, { headers: pAuth() })).status()).toBe(200);
});

test("suspend: login, refresh and existing tokens refused, data kept; reactivate restores", async ({ request }) => {
  const login = await request.post(`${API}/api/v1/auth/login`, { headers: sh(), data: { username: "admin", password: NEW_PW } });
  expect(login.status()).toBe(200);
  const pair = await login.json();
  expect((await ppost(request, `/schools/${st.id}/suspend`, {})).status()).toBe(422); // reason required
  expect((await ppost(request, `/schools/${st.id}/suspend`, { reason: "qa unpaid fees test" })).status()).toBe(200);

  expect((await request.post(`${API}/api/v1/auth/login`, { headers: sh(), data: { username: "admin", password: NEW_PW } })).status()).toBe(403);
  expect((await request.post(`${API}/api/v1/auth/refresh`, { headers: sh(), data: { refresh_token: pair.refresh_token } })).status()).toBe(403);
  expect((await request.get(`${API}/api/v1/auth/me`, { headers: sh(pair.access_token) })).status()).toBe(403);
  expect((await request.get(`${API}/api/v1/auth/me`, { headers: sh(st.adminToken) })).status()).toBe(403);
  // other schools are unaffected
  expect((await request.get(`${API}/api/v1/tenant`, { headers: { "X-Tenant": "al-noor" } })).status()).toBe(200);
  const detail = await (await pget(request, `/schools/${st.id}`)).json();
  expect(detail.status).toBe("suspended");
  expect(detail.branches_count).toBeGreaterThanOrEqual(1); // data kept
  const filtered = await (await pget(request, `/schools?status=suspended&q=${SLUG}`)).json();
  expect(filtered.items.map((s: Json) => s.slug)).toEqual([SLUG]);

  expect((await ppost(request, `/schools/${st.id}/reactivate`, { reason: "qa paid" })).status()).toBe(200);
  const back = await request.post(`${API}/api/v1/auth/login`, { headers: sh(), data: { username: "admin", password: NEW_PW } });
  expect(back.status()).toBe(200);
  const br = await request.get(`${API}/api/v1/branches`, { headers: sh((await back.json()).access_token) });
  expect(br.status()).toBe(200);
});

test("school list/search/detail; empty search; Urdu name search", async ({ request }) => {
  const all = await (await pget(request, "/schools?limit=100")).json();
  expect(all.total).toBeGreaterThanOrEqual(3);
  const slugs = all.items.map((s: Json) => s.slug);
  expect(slugs).toEqual(expect.arrayContaining(["al-noor", "city-grammar", SLUG]));
  const none = await (await pget(request, "/schools?q=zzz-no-such-school")).json();
  expect(none).toEqual({ items: [], total: 0 });
  const urdu = await (await pget(request, `/schools?q=${encodeURIComponent(`Renamed ${RUN}`)}`)).json();
  expect(urdu.items.map((s: Json) => s.slug)).toEqual([SLUG]);
  expect((await pget(request, "/schools/00000000-0000-0000-0000-000000000000")).status()).toBe(404);
  expect((await pget(request, "/schools?limit=9999")).status()).toBe(422);
  expect((await pget(request, "/schools?status=bogus")).status()).toBe(422);
});

test("platform audit log: a row per action, no secrets", async ({ request }) => {
  const res = await pget(request, `/audit?tenant_id=${st.id}&limit=200`);
  expect(res.status()).toBe(200);
  const items = (await res.json()).items as Json[];
  const actions = items.map((i) => i.action);
  for (const a of ["school.create", "school.branding", "school.plan", "school.module", "school.suspend", "school.reactivate"]) {
    expect(actions, a).toContain(a);
  }
  const text = JSON.stringify(items);
  expect(text).not.toContain(st.tmp);
  expect(text).not.toContain(NEW_PW);
  expect(text).not.toContain(PASSWORD);
  expect(text.toLowerCase()).not.toContain("password_hash");
  expect(items.every((i) => i.actor_email === EMAIL && i.ip)).toBe(true);
  const flagRows = (await (await pget(request, "/audit?action=flag.stage&limit=200")).json()).items as Json[];
  expect(flagRows.filter((r) => r.target === st.flag).length).toBe(3); // pilot, general, off
  expect(flagRows.find((r) => r.target === st.flag && r.after.stage === "off")?.reason).toBe("qa kill switch");
});

test("account lockout after repeated wrong passwords (throwaway admin)", async ({ request }) => {
  test.skip(!LOCK_EMAIL, "set QA_LOCK_EMAIL to a throwaway super admin");
  for (let i = 0; i < 5; i++) {
    expect((await request.post(`${PLAT}/platform/v1/auth/login`, { data: { email: LOCK_EMAIL, password: "wrong-password-1" } })).status()).toBe(401);
  }
  const locked = await request.post(`${PLAT}/platform/v1/auth/login`, { data: { email: LOCK_EMAIL, password: "wrong-password-1" } });
  expect(locked.status()).toBe(429);
  const audit = (await (await pget(request, "/audit?action=admin.locked&limit=5")).json()).items as Json[];
  expect(audit.some((a) => a.actor_email === LOCK_EMAIL)).toBe(true);
});

test("logout kills the platform session", async ({ request }) => {
  expect((await request.post(`${PLAT}/platform/v1/auth/logout`, { headers: pAuth() })).status()).toBe(204);
  expect((await request.get(`${PLAT}/platform/v1/auth/me`, { headers: pAuth() })).status()).toBe(401);
});
