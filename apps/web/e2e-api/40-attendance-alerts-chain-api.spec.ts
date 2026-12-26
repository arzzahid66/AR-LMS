import { execFileSync, execSync } from "node:child_process";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify, type ECDH } from "node:crypto";
import { request as httpRequest } from "node:http";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

// M3 parent alerts through the real chain: API -> database -> arq worker process -> a fake push service
// (TLS, answering as fcm.googleapis.com inside a private Docker network) whose payloads are decrypted here.
// THROWAWAY STACK ONLY (turns flags and modules off, shifts dates, stops the worker).
// Needs: QA_PSQL (psql command), FAKE_PUSH (the fake's log URL), WORKER_CONTAINERS (comma separated, two for
// the two-worker test), VAPID_PUBLIC_KEY (the stack's). The fake answers by path: gone404, gone410,
// flaky (503 twice), slow (2 s). NO_VAPID=1: only the "keys not set" test, on a stack without keys.

const PW = "fss-dev-pass-2026";
const OWN = "Parent-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PORT = process.env.PORT ?? "3200";
const PSQL = process.env.QA_PSQL ?? "";
const FAKE = process.env.FAKE_PUSH ?? "";
const WORKERS = (process.env.WORKER_CONTAINERS ?? "").split(",").filter(Boolean);
const NO_VAPID = !!process.env.NO_VAPID;
const PUBLIC = process.env.VAPID_PUBLIC_KEY ?? "";
const RUN = Date.now().toString(36);
const A = "al-noor";
const C = "city-grammar";

test.skip(!PSQL || !FAKE || !WORKERS.length, "needs the alert chain stack (QA_PSQL, FAKE_PUSH, WORKER_CONTAINERS)");
test.use({ channel: "chromium" });
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
const admins: Record<string, string> = {};
const names: Record<string, string> = {};

// ---- plumbing ----

async function raw(school: string, method: string, path: string, data?: unknown, token = admins[school]) {
  return api.fetch(`${API}/api/v1${path}`, { method, data, headers: { "X-Tenant": school, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
}
async function call(school: string, method: string, path: string, data?: unknown, token = admins[school]) {
  const res = await raw(school, method, path, data, token);
  expect(res.ok(), `${school} ${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const login = async (school: string, username: string, password = OWN) => (await call(school, "POST", "/auth/login", { username, password }, "")).access_token as string;

/** Superuser SQL with the school's context set (for the audit triggers); returns the statement's rows. */
function sql(school: string, statement: string): string {
  const input = `\\o /dev/null\nSET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${school}';\n\\o\n${statement}\n`;
  return execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, { input }).toString().trim();
}
const tenant = "current_setting('app.tenant_id')::uuid";
const flag = (school: string, key: string, on: boolean) =>
  sql(
    school,
    on
      ? `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${key}' AND stage = 'off'; INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT ${tenant}, '${key}' ON CONFLICT DO NOTHING;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = '${key}' AND tenant_id = ${tenant};`,
  );

type Ran = { tried: number; sent: number; errors: number };
/** Enqueues the worker's own cron job `times` times through Redis; the real arq processes run them. */
function kick(job = "cron:attendance_alerts", times = 1): Ran[] {
  const script = `import asyncio, json, os
from arq import create_pool
from arq.connections import RedisSettings
from arq.jobs import JobStatus
from app.worker import pack_job
async def main():
    p = await create_pool(RedisSettings.from_dsn(os.environ['REDIS_URL']), job_serializer=pack_job, job_deserializer=json.loads)
    jobs = [await p.enqueue_job('${job}') for _ in range(${times})]
    for j in jobs:
        while await j.status() in (JobStatus.queued, JobStatus.deferred):
            await asyncio.sleep(0.2)
asyncio.run(main())`;
  const since = execFileSync("docker", ["exec", WORKERS[0]!, "date", "+%s"]).toString().trim();
  execFileSync("docker", ["exec", WORKERS[0]!, "/opt/venv/bin/python", "-c", script], { timeout: 120_000 });
  // cron jobs keep no result, stay "in progress" for a minute and log no job id: once ours are picked up,
  // wait until every started run has its result line in the workers' logs
  for (let attempt = 0; ; attempt++) {
    const logs = WORKERS.map((w) => execSync(`docker logs --since ${since} ${w} 2>&1`, { maxBuffer: 1 << 24 }).toString()).join("\n");
    const found = [...logs.matchAll(new RegExp(`\u2190 ${job} \u25cf (.*)`, "g"))].map((m) => m[1]!);
    const started = logs.split(`\u2192 ${job}(`).length - 1;
    if (started >= times && found.length >= started) {
      // a scheduled run may hold rows at the same moment: wait until nothing is being sent
      while (sql(A, "SELECT count(*) FROM attendance_alerts WHERE claimed_until > now();") !== "0") execSync("docker exec " + WORKERS[0] + " sleep 1");
      return found.map((f) => JSON.parse(f.replaceAll("'", '"')) as Ran);
    }
    if (attempt > 40) throw new Error(`no result in the worker log for ${job}`);
    execSync(`docker exec ${WORKERS[0]} sleep 0.5`);
  }
}
/** Every waiting alert of the school is due now, then the worker runs. */
function deliver(school = A) {
  sql(school, `UPDATE attendance_alerts SET due_at = now() WHERE state = 'pending' AND tenant_id = ${tenant};`);
  return kick();
}
const rows = (school: string, studentId: string) =>
  sql(school, `SELECT state || '/' || status || '/' || coalesce(sent_status, '-') FROM attendance_alerts WHERE student_id = '${studentId}' ORDER BY user_id;`).split("\n").filter(Boolean);

// ---- phones and what reached them ----

type Phone = { tag: string; endpoint: string; ecdh: ECDH; auth: Buffer; keys: { p256dh: string; auth: string } };
function newPhone(tag: string): Phone {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { tag, endpoint: `https://fcm.googleapis.com/fcm/send/${RUN}-${tag}`, ecdh, auth, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } };
}
type Hit = { path: string; at: number; status: number; headers: Record<string, string>; body: string };
const hits = async (phone: Phone): Promise<Hit[]> => ((await (await api.get(FAKE)).json()) as Hit[]).filter((h) => h.path === `/fcm/send/${RUN}-${phone.tag}`);

type Payload = { v: number; title: string; body: string; icon: string | null; url: string; tag: string; date: string };
/** RFC 8291 / 8188, as a phone's browser does it. */
function open(phone: Phone, hit: Hit): Payload {
  const body = Buffer.from(hit.body, "base64");
  const salt = body.subarray(0, 16);
  const idlen = body[20]!;
  const sender = body.subarray(21, 21 + idlen);
  const sealed = body.subarray(21 + idlen);
  const derive = (ikm: Buffer, s: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync("sha256", ikm, s, info, n));
  const ikm = derive(phone.ecdh.computeSecret(sender), phone.auth, Buffer.concat([Buffer.from("WebPush: info\0"), phone.ecdh.getPublicKey(), sender]), 32);
  const cipher = createDecipheriv("aes-128-gcm", derive(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16), derive(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  cipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([cipher.update(sealed.subarray(0, sealed.length - 16)), cipher.final()]);
  let end = plain.length - 1;
  while (plain[end] === 0) end--;
  return JSON.parse(plain.subarray(0, end).toString("utf8"));
}
const texts = async (phone: Phone) => (await hits(phone)).map((h) => open(phone, h).body);

// ---- people ----

type Kid = { id: string; first: string; enrollment?: string; guardians: { id: string }[] };
type Section = { school: string; id: string; kids: Kid[]; today: string };
let klass = 0;

async function section(school: string, kids: { first: string; guardians?: string[] }[], label = ""): Promise<Section> {
  const branch = (await call(school, "GET", "/branches")).find((b: { is_main: boolean }) => b.is_main).id;
  const created = await call(school, "POST", "/students/classes", { name: `Chain ${RUN} ${label || ++klass}`, level_order: 80, branch_id: branch });
  const id = (await call(school, "POST", "/students/sections", { name: "A", class_id: created.id })).id as string;
  const made: Kid[] = [];
  for (const [i, k] of kids.entries()) {
    const s = await call(school, "POST", "/students", {
      first_name: k.first, last_name: RUN, branch_id: branch, section_id: id, roll_no: i + 1,
      guardians: (k.guardians ?? ["Father"]).map((g) => ({ first_name: g, last_name: RUN, relation: g.toLowerCase(), phone: "0300-1234567" })),
    });
    made.push({ id: s.id, first: k.first, guardians: s.guardians });
  }
  const sheet = await call(school, "GET", `/attendance/sections/${id}`);
  for (const k of made) k.enrollment = sheet.students.find((s: { student_id: string }) => s.student_id === k.id).enrollment_id;
  return { school, id, kids: made, today: sheet.date };
}
/** One status per kid, in the section's order. */
const save = (s: Section, ...statuses: string[]) =>
  call(s.school, "PUT", `/attendance/sections/${s.id}`, { date: s.today, records: s.kids.map((k, i) => ({ enrollment_id: k.enrollment, status: statuses[i] ?? statuses[0] })) });

type Parent = { username: string; token: string; guardian: string };
async function parent(school: string, guardian: string, username: string, ...phones: Phone[]): Promise<Parent> {
  const temporary = (await call(school, "POST", `/students/guardians/${guardian}/login`, { username })).temporary_password as string;
  await call(school, "POST", "/auth/change-password", { current_password: temporary, new_password: OWN }, await login(school, username, temporary));
  const token = await login(school, username);
  for (const p of phones) await call(school, "PUT", "/parent/alerts/phone", { endpoint: p.endpoint, ...p.keys }, token);
  return { username, token, guardian };
}
const window_ = (school: string, minutes: number) => call(school, "PUT", "/attendance/alerts/settings", { undo_minutes: minutes });

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  for (const school of [A, C]) {
    admins[school] = await login(school, "admin", PW);
    flag(school, "parent_portal", true);
    flag(school, "attendance_alerts", true);
    names[school] = sql(school, `SELECT name FROM tenants WHERE id = ${tenant};`);
  }
});
// an access token lasts 15 minutes; this file runs longer than that on a slow machine
test.beforeEach(async () => {
  for (const school of [A, C]) admins[school] = await login(school, "admin", PW);
});
test.afterAll(async () => {
  for (const school of [A, C]) {
    sql(school, `UPDATE tenant_modules SET enabled = true WHERE tenant_id = ${tenant} AND module_key = 'attendance';`);
    flag(school, "attendance_alerts", true);
  }
  await api.dispose();
});

test.describe("sending", () => {
  test.skip(NO_VAPID, "needs VAPID keys");

  test("the undo window: nothing before it ends, then only the last status, once", async () => {
    const s = await section(A, [{ first: "Undo" }]);
    const phone = newPhone("undo");
    await parent(A, s.kids[0]!.guardians[0]!.id, `undo-${RUN}`, phone);
    await window_(A, 1);
    await save(s, "P");
    await new Promise((r) => setTimeout(r, 20_000));
    kick();
    expect(await hits(phone)).toHaveLength(0);
    const changed = Date.now();
    await save(s, "A"); // the window starts again
    kick();
    expect(await hits(phone)).toHaveLength(0);
    // no forcing: the worker's own 30 s schedule sends it
    await expect.poll(async () => (await hits(phone)).length, { timeout: 120_000, intervals: [3000] }).toBe(1);
    const [hit] = await hits(phone);
    expect(hit!.at * 1000 - changed).toBeGreaterThan(55_000);
    expect(hit!.at * 1000 - changed).toBeLessThan(100_000);
    const got = open(phone, hit!);
    expect(got.body).toBe("Undo is absent today (not in class at attendance time). Please contact the school if this is wrong.");
    expect(got).toMatchObject({ v: 1, title: names[A], url: `/parent/attendance?child=${s.kids[0]!.id}`, tag: `attendance-${s.kids[0]!.id}-${s.today}`, date: s.today });
    // nothing but the child's first name, status and school
    expect(Object.keys(got).sort()).toEqual(["body", "date", "icon", "tag", "title", "url", "v"]);
    expect(JSON.stringify(got)).not.toMatch(new RegExp(`${RUN}|0300|Chain|Father`));

    // RFC 8292 / 8030 headers
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(hit!.headers.authorization!)!;
    expect(k).toBe(PUBLIC);
    const [h, p, sig] = jwt!.split(".");
    const point = Buffer.from(PUBLIC, "base64url");
    const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") } });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"))).toBe(true);
    const claims = JSON.parse(Buffer.from(p!, "base64url").toString());
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.sub).toMatch(/^mailto:/);
    expect(claims.exp - Date.now() / 1000).toBeLessThanOrEqual(86_400);
    expect(hit!.headers["content-encoding"]).toBe("aes128gcm");
    expect(hit!.headers.urgency).toBe("high");
    expect(hit!.headers.topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    // never kept past the school's midnight
    const left = Number(sql(A, "SELECT extract(epoch FROM (((now() AT TIME ZONE 'Asia/Karachi')::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi') - now())::int;"));
    expect(Math.abs(Number(hit!.headers.ttl) - left)).toBeLessThan(120);
    await new Promise((r) => setTimeout(r, 35_000)); // one more scheduled run
    expect(await hits(phone)).toHaveLength(1);
    await window_(A, 5);
  });

  test("changed back inside the window, same status again, corrections, leave", async () => {
    const s = await section(A, [{ first: "Fix" }, { first: "Leave" }]);
    const fix = newPhone("fix");
    const leave = newPhone("leave");
    await parent(A, s.kids[0]!.guardians[0]!.id, `fix-${RUN}`, fix);
    await parent(A, s.kids[1]!.guardians[0]!.id, `leave-${RUN}`, leave);
    await window_(A, 30);
    await save(s, "A", "LV");
    await save(s, "P", "LV");
    await save(s, "L", "LV");
    expect(await hits(fix)).toHaveLength(0);
    deliver();
    expect(await texts(fix)).toHaveLength(1);
    expect((await texts(fix))[0]).toMatch(/^Fix reached school late today( \(\d{1,2}:\d\d AM\))?\.$/);
    expect(await hits(leave)).toHaveLength(0);
    expect(rows(A, s.kids[1]!.id)).toEqual([]);

    await save(s, "L", "LV"); // same status again
    deliver();
    expect(await hits(fix)).toHaveLength(1);
    await save(s, "A", "LV");
    await save(s, "L", "LV"); // changed and changed back before the correction left
    deliver();
    expect(await hits(fix)).toHaveLength(1);
    await save(s, "P", "P");
    deliver();
    expect((await texts(fix))[1]).toBe("Update: Fix is marked Present.");
    expect((await texts(leave))[0]).toMatch(/^Leave has reached school\. Today's attendance is marked: Present/);
    await save(s, "LV", "P");
    deliver();
    deliver();
    expect((await texts(fix)).slice(2)).toEqual(["Update: Fix is marked On leave."]);
    await save(s, "HD", "P");
    deliver();
    expect((await texts(fix)).slice(3)).toEqual(["Update: Fix is marked Half day."]);
    // one tag per child and day: the phone replaces, never stacks
    expect(new Set((await hits(fix)).map((h) => open(fix, h).tag)).size).toBe(1);
  });

  test("the time is in the text only for a mark saved before 11:00 school time", async () => {
    const s = await section(A, [{ first: "Early" }, { first: "Edge" }, { first: "Noon" }]);
    const phones = [newPhone("early"), newPhone("edge"), newPhone("noon")];
    for (const [i, k] of s.kids.entries()) await parent(A, k.guardians[0]!.id, `time${i}-${RUN}`, phones[i]!);
    await window_(A, 30);
    await save(s, "P", "L", "P");
    for (const [i, at] of ["08:05", "10:59", "11:00"].entries())
      sql(A, `UPDATE student_attendance SET marked_at = (date + time '${at}') AT TIME ZONE 'Asia/Karachi' WHERE enrollment_id = '${s.kids[i]!.enrollment}' AND date = '${s.today}';`);
    deliver();
    expect(await texts(phones[0]!)).toEqual(["Early has reached school. Today's attendance is marked: Present (8:05 AM)."]);
    expect(await texts(phones[1]!)).toEqual(["Edge reached school late today (10:59 AM)."]);
    expect(await texts(phones[2]!)).toEqual(["Noon has reached school. Today's attendance is marked: Present."]);
  });

  test("two guardians, siblings, two phones, and muted present", async () => {
    const s = await section(A, [{ first: "Sib One", guardians: ["Father", "Mother"] }, { first: "Sib Two" }]);
    const [one, two] = s.kids;
    // link the father of the first child to the second one too
    const family = sql(A, `SELECT family_id FROM students WHERE id = '${one!.id}';`);
    sql(A, `UPDATE students SET family_id = '${family}' WHERE id = '${two!.id}';`);
    const father = one!.guardians[0]!.id;
    await call(A, "POST", `/students/${two!.id}/guardians/${father}`);
    const [f1, f2, m] = [newPhone("dad1"), newPhone("dad2"), newPhone("mum")];
    await parent(A, father, `dad-${RUN}`, f1, f2);
    const mum = await parent(A, one!.guardians[1]!.id, `mum-${RUN}`, m);
    await call(A, "PUT", "/parent/alerts/mute", { mute_present: true }, mum.token);
    await window_(A, 0);
    await save(s, "P", "P");
    deliver();
    for (const phone of [f1, f2]) {
      const got = (await hits(phone)).map((h) => open(phone, h));
      expect(got.map((g) => g.url).sort()).toEqual([one, two].map((k) => `/parent/attendance?child=${k!.id}`).sort());
      expect(got.map((g) => g.body).join()).toContain("Sib One has reached school");
      expect(got.map((g) => g.body).join()).toContain("Sib Two has reached school");
    }
    expect(await hits(m)).toHaveLength(0); // muted present
    await save(s, "A", "P");
    deliver();
    expect((await texts(m))[0]).toContain("Sib One is absent today"); // absent cannot be muted
    await save(s, "L", "P");
    deliver();
    await save(s, "HD", "P");
    deliver();
    await save(s, "P", "P");
    deliver(); // a correction back to present reaches a muted parent too
    expect((await texts(m)).slice(1)).toEqual(["Update: Sib One is marked Late.", "Update: Sib One is marked Half day.", "Update: Sib One is marked Present."]);
    expect(await hits(f1)).toHaveLength(6);
    await window_(A, 5);
  });

  test("checked again when sending: unlinked guardian, disabled login, flag, module, school suspended", async () => {
    const s = await section(A, [{ first: "Unlink", guardians: ["Father", "Mother"] }, { first: "Disable" }]);
    const [gone, stays, off] = [newPhone("unlinked"), newPhone("stays"), newPhone("disabled")];
    await parent(A, s.kids[0]!.guardians[0]!.id, `unl-${RUN}`, gone);
    await parent(A, s.kids[0]!.guardians[1]!.id, `sty-${RUN}`, stays);
    await parent(A, s.kids[1]!.guardians[0]!.id, `dis-${RUN}`, off);
    await window_(A, 30);
    await save(s, "A", "A");
    await call(A, "DELETE", `/students/${s.kids[0]!.id}/guardians/${s.kids[0]!.guardians[0]!.id}`);
    await call(A, "POST", `/students/guardians/${s.kids[1]!.guardians[0]!.id}/login/disable`);
    deliver();
    expect(await hits(gone)).toHaveLength(0);
    expect(await hits(off)).toHaveLength(0);
    expect(await hits(stays)).toHaveLength(1);

    const cases: [string, () => void, () => void][] = [
      ["alerts flag off", () => flag(A, "attendance_alerts", false), () => flag(A, "attendance_alerts", true)],
      ["parent portal off", () => flag(A, "parent_portal", false), () => flag(A, "parent_portal", true)],
      ["module off", () => sql(A, `UPDATE tenant_modules SET enabled = false WHERE tenant_id = ${tenant} AND module_key = 'attendance';`), () => sql(A, `UPDATE tenant_modules SET enabled = true WHERE tenant_id = ${tenant} AND module_key = 'attendance';`)],
      ["school suspended", () => sql(A, `UPDATE tenants SET status = 'suspended' WHERE id = ${tenant};`), () => sql(A, `UPDATE tenants SET status = 'active' WHERE id = ${tenant};`)],
    ];
    let status = "A";
    for (const [name, down, up] of cases) {
      status = status === "A" ? "L" : "A";
      const before = (await hits(stays)).length;
      await save(s, status, "A");
      down();
      try {
        deliver();
      } finally {
        up();
      }
      expect((await hits(stays)).length, name).toBe(before);
      expect(rows(A, s.kids[0]!.id).some((r) => r.startsWith("skipped")), name).toBe(true);
      deliver();
      expect((await hits(stays)).length, `${name}: not sent later`).toBe(before);
    }
  });

  test("worker down past midnight: expired, never sent late", async () => {
    const s = await section(A, [{ first: "Night" }]);
    const phone = newPhone("night");
    await parent(A, s.kids[0]!.guardians[0]!.id, `night-${RUN}`, phone);
    await window_(A, 0);
    execFileSync("docker", ["stop", ...WORKERS]);
    try {
      await save(s, "A"); // saving works with no worker at all
      sql(A, `UPDATE attendance_alerts SET date = date - 1, due_at = due_at - interval '1 day' WHERE student_id = '${s.kids[0]!.id}';`);
    } finally {
      execFileSync("docker", ["start", ...WORKERS]);
    }
    kick();
    expect(await hits(phone)).toHaveLength(0);
    expect(rows(A, s.kids[0]!.id)).toEqual(["expired/A/-"]);
  });

  test("404 and 410 remove the phone, a temporary failure is retried", async () => {
    const s = await section(A, [{ first: "Dead" }, { first: "Flaky" }]);
    const [g404, g410, live, flaky] = [newPhone("a-gone404"), newPhone("a-gone410"), newPhone("a-live"), newPhone("a-flaky")];
    const dead = await parent(A, s.kids[0]!.guardians[0]!.id, `dead-${RUN}`, g404, g410, live);
    await parent(A, s.kids[1]!.guardians[0]!.id, `flk-${RUN}`, flaky);
    await window_(A, 0);
    await save(s, "A", "A");
    kick();
    expect([(await hits(g404)).length, (await hits(g410)).length, (await hits(live)).length]).toEqual([1, 1, 1]);
    expect((await call(A, "GET", "/parent/alerts", undefined, dead.token)).phones).toBe(1);
    expect(await hits(flaky)).toHaveLength(1);
    expect(rows(A, s.kids[1]!.id)).toEqual(["pending/A/-"]);
    kick(); // not due yet
    expect(await hits(flaky)).toHaveLength(1);
    // the first retry really waits a minute and is sent by the worker's own schedule
    await expect.poll(async () => (await hits(flaky)).length, { timeout: 130_000, intervals: [3000] }).toBe(2);
    const [first, second] = await hits(flaky);
    expect(second!.at - first!.at).toBeGreaterThan(55);
    kick(); // the second wait is longer (5 minutes)
    expect(await hits(flaky)).toHaveLength(2);
    deliver();
    expect((await hits(flaky)).map((h) => h.status)).toEqual([503, 503, 201]);
    expect(new Set((await hits(flaky)).map((h) => h.headers.topic)).size).toBe(1);
    deliver();
    expect(await hits(flaky)).toHaveLength(3);
    expect(await hits(g404)).toHaveLength(1);
  });

  test("two workers running at once never send one alert twice", async () => {
    test.skip(WORKERS.length < 2, "needs two worker containers");
    const kids = Array.from({ length: 45 }, (_, i) => ({ first: `Many${i}` }));
    const s = await section(A, kids);
    // one login and one slow phone per child, straight into the database
    const phones = s.kids.map((_, i) => newPhone(`w${i}-slow`));
    sql(A, s.kids.map((k, i) => {
      const p = phones[i]!;
      return `WITH u AS (INSERT INTO users (username, password_hash, must_change_password) SELECT 'w${i}-${RUN}', password_hash, false FROM users WHERE username = 'admin' AND tenant_id = ${tenant} RETURNING id, token_version),
 g AS (UPDATE guardians SET user_id = (SELECT id FROM u) WHERE id = '${k.guardians[0]!.id}')
 INSERT INTO push_subscriptions (user_id, token_version, endpoint, endpoint_hash, p256dh, auth) SELECT id, token_version, '${p.endpoint}', encode(sha256(convert_to('${p.endpoint}', 'UTF8')), 'hex'), '${p.keys.p256dh}', '${p.keys.auth}' FROM u;`;
    }).join("\n"));
    await window_(A, 30);
    await save(s, "A");
    sql(A, `UPDATE attendance_alerts SET due_at = now() WHERE state = 'pending' AND tenant_id = ${tenant};`);
    // four jobs at once: the two workers run them side by side
    const results = kick("cron:attendance_alerts", 4);
    expect(results.every((r) => r.errors === 0), JSON.stringify(results)).toBe(true);
    await expect.poll(async () => (await Promise.all(phones.map(hits))).filter((h) => h.length > 0).length, { timeout: 60_000 }).toBe(45);
    await new Promise((r) => setTimeout(r, 5000));
    expect((await Promise.all(phones.map(hits))).map((h) => h.length)).toEqual(phones.map(() => 1));
    expect(results.filter((r) => r.tried > 0).length, `runs that claimed rows: ${JSON.stringify(results)}`).toBeGreaterThan(1);
    await window_(A, 5);
  });

  test("two schools with the same names and phone numbers stay apart", async () => {
    const out: { school: string; s: Section; phone: Phone; p: Parent }[] = [];
    for (const school of [A, C]) {
      const s = await section(school, [{ first: "Ahmed Khan" }, { first: "احمد خان" }], "Class 5");
      const phone = newPhone(`same-${school}`);
      const p = await parent(school, s.kids[0]!.guardians[0]!.id, `same-${RUN}`, phone); // one username in both
      await window_(school, 0);
      out.push({ school, s, phone, p });
    }
    await save(out[0]!.s, "A");
    await save(out[1]!.s, "L");
    kick();
    for (const { school, s, phone } of out) {
      const got = (await hits(phone)).map((h) => open(phone, h));
      expect(got, school).toHaveLength(1);
      expect(got[0]!.title).toBe(names[school]);
      expect(got[0]!.url).toContain(s.kids[0]!.id);
      expect(got[0]!.body).toContain(school === A ? "Ahmed Khan is absent" : "Ahmed Khan reached school late");
    }
    // A's parent token means nothing at C
    expect((await raw(C, "GET", "/parent/alerts", undefined, out[0]!.p.token)).status()).toBe(401);
    const officeC = await call(C, "GET", "/attendance/alerts?page_size=200");
    expect(officeC.items.map((i: { student_id: string }) => i.student_id)).not.toContain(out[0]!.s.kids[1]!.id);
    for (const school of [A, C]) await window_(school, 5);
  });

  test("a teacher sees only their own sections; who may set the waiting time", async ({ page }) => {
    const mine = await section(A, [{ first: "Mine" }, { first: "مینہ" }]);
    const other = await section(A, [{ first: "Theirs" }]);
    const branch = (await call(A, "GET", "/branches")).find((b: { is_main: boolean }) => b.is_main).id;
    const roles = (await call(A, "GET", "/roles")) as { id: string; key: string }[];
    const person = async (role: string) => {
      const username = `${role}-${RUN}`;
      const user = await call(A, "POST", "/users", { username, temporary_password: "Temp-pass-12345!" });
      await call(A, "POST", `/users/${user.id}/roles`, { role_id: roles.find((r) => r.key === role)!.id, branch_id: role === "teacher" ? null : branch });
      await call(A, "POST", "/auth/change-password", { current_password: "Temp-pass-12345!", new_password: OWN }, await login(A, username, "Temp-pass-12345!"));
      return { id: user.id as string, token: await login(A, username) };
    };
    const teacher = await person("teacher");
    const accountant = await person("accountant");
    const staff = await call(A, "POST", "/students/staff", { name: `Teacher ${RUN}`, branch_id: branch, user_id: teacher.id });
    await call(A, "PUT", `/students/sections/${mine.id}/class-teacher`, { staff_id: staff.id });
    await window_(A, 30);
    await save(mine, "A");
    await save(other, "A");
    const seen = await call(A, "GET", "/attendance/alerts?page_size=200", undefined, teacher.token);
    expect(seen.items.map((i: { student_id: string }) => i.student_id).sort()).toEqual(mine.kids.map((k) => k.id).sort());
    expect(seen.total).toBe(2);
    const office = await call(A, "GET", "/attendance/alerts?page_size=200");
    expect(office.items.map((i: { student_id: string }) => i.student_id)).toEqual(expect.arrayContaining([other.kids[0]!.id]));

    // the same on screen at 360px: own children only, and no waiting-time setting
    await page.goto(`/login?school=${A}`);
    await page.getByLabel("Username").fill(`teacher-${RUN}`);
    await page.getByLabel("Password", { exact: true }).fill(OWN);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/(home|teacher)/);
    await page.goto("/admin/attendance");
    const panel = page.getByTestId("alerts-panel");
    await panel.getByText(/^Show students/).click();
    await expect(panel.getByRole("listitem").filter({ hasText: RUN })).toHaveCount(2);
    await expect(panel.getByRole("listitem").filter({ hasText: "مینہ" })).toContainText("No parent login");
    await expect(panel).not.toContainText("Theirs");
    await expect(panel.getByLabel("Minutes to wait before sending")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    const put = (minutes: unknown, token?: string) => raw(A, "PUT", "/attendance/alerts/settings", { undo_minutes: minutes }, token);
    expect((await put(3, teacher.token)).status()).toBe(403);
    expect((await put(3, accountant.token)).status()).toBe(403);
    expect((await raw(A, "GET", "/attendance/alerts", undefined, accountant.token)).status()).toBe(403);
    const par = await parent(A, mine.kids[0]!.guardians[0]!.id, `who-${RUN}`);
    expect((await put(3, par.token)).status()).toBe(403);
    expect((await raw(A, "GET", "/attendance/alerts", undefined, par.token)).status()).toBe(403);
    for (const bad of [-1, 31, "x", 2.5, null]) expect((await put(bad)).status(), String(bad)).toBe(422);
    for (const ok of [0, 30, 5]) expect((await put(ok)).status()).toBe(200);
  });

  test("alert rows older than 90 days go in the nightly job", async () => {
    const s = await section(A, [{ first: "Old" }]);
    await parent(A, s.kids[0]!.guardians[0]!.id, `old-${RUN}`);
    await save(s, "A");
    for (const age of [90, 91, 400])
      sql(A, `INSERT INTO attendance_alerts (student_id, date, user_id, status, due_at) SELECT student_id, date - ${age}, user_id, status, due_at FROM attendance_alerts WHERE student_id = '${s.kids[0]!.id}' AND date = '${s.today}';`);
    kick("cron:student_import_cleanup");
    expect(sql(A, `SELECT date '${s.today}' - date FROM attendance_alerts WHERE student_id = '${s.kids[0]!.id}' ORDER BY 1;`).split("\n")).toEqual(["0", "90"]);
    expect(sql(A, `SELECT count(*) FROM student_attendance WHERE enrollment_id = '${s.kids[0]!.enrollment}';`)).toBe("1");
  });

  test("saving a class of 60 is not noticeably slower with alerts", async () => {
    const s = await section(A, Array.from({ length: 60 }, (_, i) => ({ first: `Speed${i}`, guardians: ["Father", "Mother"] })));
    sql(A, s.kids.flatMap((k, i) => k.guardians.map((g, j) =>
      `WITH u AS (INSERT INTO users (username, password_hash, must_change_password) SELECT 'sp${i}-${j}-${RUN}', password_hash, false FROM users WHERE username = 'admin' AND tenant_id = ${tenant} RETURNING id) UPDATE guardians SET user_id = (SELECT id FROM u) WHERE id = '${g.id}';`)).join("\n"));
    await window_(A, 30);
    let status = "P";
    const median = async () => {
      const times: number[] = [];
      for (let i = 0; i < 11; i++) {
        status = status === "P" ? "A" : "P"; // every row changes every time
        const t = performance.now();
        await save(s, status);
        times.push(performance.now() - t);
      }
      return times.sort((a, b) => a - b)[5]!;
    };
    flag(A, "attendance_alerts", false);
    const off = await median();
    flag(A, "attendance_alerts", true);
    const on = await median();
    console.log(`save time, class of 60, 2 guardians each: ${Math.round(off)} ms without alerts, ${Math.round(on)} ms with`);
    expect(on - off).toBeLessThan(400);
    expect(on).toBeLessThan(1500);
    // leave nothing waiting for later tests
    sql(A, `UPDATE attendance_alerts SET state = 'skipped' WHERE state = 'pending' AND tenant_id = ${tenant};`);
    await window_(A, 5);
  });

  // ---- The lead's last changes, in a browser ----

  async function fakeBrowserPush(context: BrowserContext, phone: Phone) {
    await context.grantPermissions(["notifications"]);
    await context.addInitScript(
      ({ endpoint, keys }) => {
        Object.defineProperty(Notification, "permission", { configurable: true, get: () => "granted" });
        Notification.requestPermission = async () => "granted";
        const make = (key: string) => ({
          endpoint,
          options: { userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key), (c) => c.charCodeAt(0)).buffer },
          toJSON: () => ({ endpoint, keys }),
          unsubscribe: async () => {
            localStorage.removeItem("fake_push");
            return true;
          },
        });
        PushManager.prototype.getSubscription = async () => {
          const key = localStorage.getItem("fake_push");
          return key ? (make(key) as unknown as PushSubscription) : null;
        };
        PushManager.prototype.subscribe = async (options) => {
          const key = btoa(String.fromCharCode(...new Uint8Array(options!.applicationServerKey as Uint8Array<ArrayBuffer>)));
          localStorage.setItem("fake_push", key);
          return make(key) as unknown as PushSubscription;
        };
      },
      { endpoint: phone.endpoint, keys: phone.keys },
    );
  }
  async function signIn(page: Page, username: string) {
    await page.goto(`/login?school=${A}`);
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Password", { exact: true }).fill(OWN);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/parent$/);
  }
  const state = (p: Parent) => call(A, "GET", "/parent/alerts", undefined, p.token) as Promise<{ phones: number; mute_present: boolean }>;
  async function family(label: string) {
    const s = await section(A, [{ first: `${label}a` }, { first: `${label}b` }]);
    const a = await parent(A, s.kids[0]!.guardians[0]!.id, `${label}-a-${RUN}`);
    const b = await parent(A, s.kids[1]!.guardians[0]!.id, `${label}-b-${RUN}`);
    return { s, a, b };
  }

  test("parent A's old tab with B signed in: Turn on and the mute switch change nothing for B", async ({ page, context }) => {
    const { a, b } = await family("tab");
    await fakeBrowserPush(context, newPhone("oldtab"));
    await signIn(page, a.username);
    await page.goto("/parent/more");
    const card = page.getByTestId("alerts-card");
    await expect(card.getByRole("button", { name: "Turn on alerts" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await context.clearCookies({ name: /^fss_(at|rt)$/ });
    const second = await context.newPage();
    await signIn(second, b.username);

    const mute = card.getByRole("switch", { name: 'Stop "present" alerts' });
    await mute.click();
    await expect(card.getByRole("alert")).toBeVisible();
    await expect(mute).toHaveAttribute("aria-checked", "false");
    expect((await state(b)).mute_present).toBe(false);
    expect((await state(a)).mute_present).toBe(false);

    await card.getByRole("button", { name: "Turn on alerts" }).click();
    await expect(card.getByRole("alert")).toContainText("Could not turn on alerts");
    await expect(card).toContainText("Alerts are off on this phone.");
    expect((await state(b)).phones).toBe(0);
    expect((await state(a)).phones).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("fake_push"))).toBeNull();
  });

  test("the worker's route: a real worker fetch passes; another login, a big body, no length are refused", async ({ page, context }) => {
    const { a, b } = await family("route");
    const phone = newPhone("route");
    await fakeBrowserPush(context, phone);
    await signIn(page, a.username);
    await page.goto("/parent/more");
    await page.getByTestId("alerts-card").getByRole("button", { name: "Turn on alerts" }).click();
    await expect(page.getByTestId("alerts-card")).toContainText("Alerts are on for this phone.");
    await page.waitForLoadState("networkidle");
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));

    /** The browser replaced the subscription: the real handler in the real worker posts it. */
    const replaced = (next: Phone) =>
      worker.evaluate(
        async ({ endpoint, keys }) => {
          const sw = self as unknown as EventTarget & { fetch: typeof fetch };
          const real = sw.fetch;
          let done!: (status: number) => void;
          const status = new Promise<number>((r) => (done = r));
          sw.fetch = async (...args) => {
            const res = await real.apply(sw, args);
            done(res.status);
            return res;
          };
          const g = globalThis as unknown as { ExtendableEvent: new (t: string) => Event };
          const event = new g.ExtendableEvent("pushsubscriptionchange");
          Object.defineProperty(event, "newSubscription", { value: { toJSON: () => ({ endpoint, keys }) } });
          Object.defineProperty(event, "waitUntil", { value: (p: Promise<unknown>) => void p });
          sw.dispatchEvent(event);
          const out = await status;
          sw.fetch = real;
          return out;
        },
        { endpoint: next.endpoint, keys: next.keys },
      );
    expect(await replaced(newPhone("route-new"))).toBe(204);
    expect((await state(a)).phones).toBe(2);

    await context.clearCookies({ name: /^fss_(at|rt)$/ });
    const second = await context.newPage();
    await signIn(second, b.username);
    // the worker registered for A is still A's (B has no subscription of its own)
    const still = context.serviceWorkers().find((w) => decodeURIComponent(w.url()).includes(`o=${A}:`));
    expect(still).toBeTruthy();
    const post = (body: string, headers: Record<string, string> = {}) =>
      second.request.post(`http://localhost:${PORT}/parent/alerts/phone`, { headers: { origin: `http://localhost:${PORT}`, "content-type": "application/json", ...headers }, data: body });
    const ownerA = decodeURIComponent(new URL(worker.url()).searchParams.get("o")!);
    const other = newPhone("route-other");
    expect((await post(JSON.stringify({ owner: ownerA, endpoint: other.endpoint, ...other.keys }))).status()).toBe(403);
    expect((await state(b)).phones).toBe(0);
    expect((await state(a)).phones).toBeLessThanOrEqual(2);

    expect((await post(JSON.stringify({ owner: ownerA, pad: "x".repeat(8000) }))).status()).toBe(413);
    const exact = JSON.stringify({ owner: "x", pad: "" });
    expect((await post(JSON.stringify({ owner: "x", pad: "x".repeat(8000 - exact.length) }))).status()).toBe(403);
    const chunked = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port: Number(PORT), path: "/parent/alerts/phone", method: "POST", headers: { host: `localhost:${PORT}`, origin: `http://localhost:${PORT}`, "content-type": "application/json", "transfer-encoding": "chunked" } }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      req.on("error", reject);
      req.end("{}");
    });
    expect(chunked).toBe(413);
  });
});

test("without VAPID keys saving still works and the office is told", async () => {
  test.skip(!NO_VAPID, "needs a stack without VAPID keys");
  const s = await section(A, [{ first: "Unset" }]);
  const p = await parent(A, s.kids[0]!.guardians[0]!.id, `unset-${RUN}`);
  await window_(A, 0);
  const phone = newPhone("unset");
  expect((await raw(A, "PUT", "/parent/alerts/phone", { endpoint: phone.endpoint, ...phone.keys }, p.token)).status()).toBe(409);
  expect((await call(A, "GET", "/parent/alerts", undefined, p.token))).toMatchObject({ sending_configured: false, public_key: null });
  await save(s, "A");
  expect(kick()[0]).toMatchObject({ errors: 0, sent: 0 });
  expect(rows(A, s.kids[0]!.id)).toEqual(["pending/A/-"]);
  const office = await call(A, "GET", "/attendance/alerts?page_size=200");
  expect(office.sending_configured).toBe(false);
  expect(office.messages.waiting).toBeGreaterThan(0);
  expect(await hits(phone)).toHaveLength(0);
  await window_(A, 5);
});
