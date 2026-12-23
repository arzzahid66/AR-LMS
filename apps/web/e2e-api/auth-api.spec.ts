import { spawnSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M1 slice 1, API mode: real login, first-login password change, refresh, logout, forgot → reset.
// Password changes and lockouts use throwaway users made per run, so the seed logins stay usable.
// The reset link is read from the dev mailer's log line in the API container.

const SEED_PASSWORD = "fss-dev-pass-2026";
const API_CONTAINER = process.env.API_CONTAINER ?? "fss-lms-api-1";

const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const RUN = Date.now().toString(36);
const TEMP_PASSWORD = "Temp-QA-pass-12345";

test.skip(!!process.env.API_DOWN, "API is stopped");

/** A new login in `school`. With `password` it has already done its first-login change. */
async function newUser(request: APIRequestContext, school: string, username: string, password?: string) {
  const H = { "X-Tenant": school };
  const signIn = async (who: string, pw: string) =>
    (await (await request.post(`${API}/api/v1/auth/login`, { headers: H, data: { username: who, password: pw } })).json()).access_token;
  const admin = { ...H, Authorization: `Bearer ${await signIn("admin", SEED_PASSWORD)}` };
  const made = await request.post(`${API}/api/v1/users`, { headers: admin, data: { username, temporary_password: TEMP_PASSWORD } });
  expect(made.status()).toBe(201);
  if (password) {
    const own = { ...H, Authorization: `Bearer ${await signIn(username, TEMP_PASSWORD)}` };
    const changed = await request.post(`${API}/api/v1/auth/change-password`, { headers: own, data: { current_password: TEMP_PASSWORD, new_password: password } });
    expect(changed.status()).toBe(200);
  }
}

// The form's own message (Next's route announcer is also role="alert").
const formAlert = (page: Page) => page.locator('main [role="alert"]');

async function openLogin(page: Page, slug: string) {
  await page.goto(`/login?school=${slug}`);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
}

async function submitLogin(page: Page, username: string, password: string) {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  // Wait for the server action's answer, so the next check never reads the previous message.
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST"),
    page.getByRole("button", { name: "Sign in" }).click(),
  ]);
}

test("login form: browser checks, generic error, no tokens for browser JS", async ({ page, context }) => {
  await openLogin(page, "al-noor");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Enter your username")).toBeVisible();
  await expect(page.getByText("Enter your password")).toBeVisible();

  await submitLogin(page, "admin", "wrong-password-1");
  await expect(formAlert(page)).toHaveText("Wrong username or password.");
  await expect(page.getByLabel("Username")).toHaveValue("admin"); // kept after the error
  await submitLogin(page, "nobody-here", "wrong-password-1");
  await expect(formAlert(page)).toHaveText("Wrong username or password."); // same message

  await submitLogin(page, "ADMIN", SEED_PASSWORD); // usernames are case-insensitive
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByText("Signed in as admin")).toBeVisible();

  const cookies = await context.cookies();
  for (const name of ["fss_at", "fss_rt"]) {
    const c = cookies.find((x) => x.name === name);
    expect(c, name).toBeDefined();
    expect(c?.httpOnly).toBe(true);
    expect(c?.sameSite).toBe("Lax");
  }
  expect(await page.evaluate(() => document.cookie)).not.toMatch(/fss_at|fss_rt/);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(/ey[A-Za-z0-9_-]{10,}\./);
  expect(await page.content()).not.toContain(cookies.find((x) => x.name === "fss_at")!.value);
});

test("expired access cookie: one refresh for parallel requests, session survives", async ({ page, context }) => {
  await openLogin(page, "al-noor");
  await submitLogin(page, "admin", SEED_PASSWORD);
  await expect(page).toHaveURL(/\/home$/);
  const before = (await context.cookies()).find((c) => c.name === "fss_rt")!.value;

  await context.clearCookies({ name: "fss_at" }); // as if the 15-minute token ran out
  // Three page loads at once with the same refresh token: without single-flight the API would see a
  // replayed token and revoke every session of this user.
  const responses = await Promise.all([0, 1, 2].map(() => page.request.get("/home", { maxRedirects: 0 })));
  for (const r of responses) expect(r.status()).toBe(200);

  await page.reload();
  await expect(page.getByText("Signed in as admin")).toBeVisible();
  const after = (await context.cookies()).find((c) => c.name === "fss_rt")!.value;
  expect(after).not.toBe(before); // rotated

  await page.goto("/home");
  await expect(page.getByText("Signed in as admin")).toBeVisible();
});

test("first login: change password blocks the app, then logout and sign in again", async ({ page, request }) => {
  const user = `qa-first-${RUN}`;
  await newUser(request, "al-noor", user);
  await openLogin(page, "al-noor");
  await submitLogin(page, user, TEMP_PASSWORD);
  await expect(page).toHaveURL(/\/change-password$/);
  await expect(page.getByText("Choose your own password before you continue.")).toBeVisible();

  await page.goto("/home"); // blocked
  await expect(page).toHaveURL(/\/change-password$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/change-password$/);

  const form = page.locator("form").filter({ has: page.getByLabel("Current password") });
  await page.getByLabel("Current password").fill(TEMP_PASSWORD);
  await page.getByLabel("New password", { exact: true }).fill("short");
  await page.getByLabel("Repeat new password").fill("short");
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("Use at least 10 characters")).toBeVisible();

  await page.getByLabel("New password", { exact: true }).fill(`my-${user}-pass`);
  await page.getByLabel("Repeat new password").fill(`my-${user}-pass`);
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("The password must not contain your username")).toBeVisible();

  await page.getByLabel("Current password").fill("not-the-password-1");
  await page.getByLabel("New password", { exact: true }).fill("Garden-path-2027");
  await page.getByLabel("Repeat new password").fill("Garden-path-2027");
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("Your current password is not correct")).toBeVisible(); // from the API

  await page.getByLabel("Current password").fill(TEMP_PASSWORD);
  await page.getByLabel("New password", { exact: true }).fill("Garden-path-2027");
  await page.getByLabel("Repeat new password").fill("Garden-path-2027");
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByText(`Signed in as ${user}`)).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/home");
  await expect(page).toHaveURL(/\/login$/);

  await submitLogin(page, user, TEMP_PASSWORD);
  await expect(formAlert(page)).toHaveText("Wrong username or password.");
  await submitLogin(page, user, "Garden-path-2027");
  await expect(page).toHaveURL(/\/home$/);
});

function latestResetPath(since: string): string | null {
  const out = spawnSync("docker", ["logs", "--since", since, API_CONTAINER], { encoding: "utf8" });
  const all = [...`${out.stdout}${out.stderr}`.matchAll(/\/reset-password\?token=([A-Za-z0-9_-]+)/g)];
  return all.length ? `/reset-password?token=${all[all.length - 1][1]}` : null;
}

test("forgot password: same message for any username; reset link sets a new password once", async ({ page, request }) => {
  const user = `qa-forgot-${RUN}`;
  await newUser(request, "city-grammar", user, SEED_PASSWORD);
  await page.goto("/forgot-password?school=city-grammar");
  await expect(page.getByRole("heading", { name: "Forgot your password?" })).toBeVisible();

  await page.getByLabel("Username").fill("no-such-user");
  await page.getByRole("button", { name: "Send reset link" }).click();
  const sent = "If the account exists, we've sent a reset link. The link works for 30 minutes.";
  await expect(page.getByRole("status")).toHaveText(sent);

  const since = new Date(Date.now() - 2000).toISOString();
  await page.goto("/forgot-password");
  await page.getByLabel("Username").fill(user);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toHaveText(sent);

  let link: string | null = null;
  await expect.poll(() => (link = latestResetPath(since)), { timeout: 10_000 }).not.toBeNull();

  await page.goto(link!);
  await expect(page.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await page.getByLabel("New password", { exact: true }).fill("River-stone-2027");
  await page.getByLabel("Repeat new password").fill("River-stone-2028");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("The two passwords do not match")).toBeVisible();
  await page.getByLabel("Repeat new password").fill("River-stone-2027");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("status")).toHaveText("Your password has been changed. You can sign in now.");

  await page.goto(link!); // single use
  await page.getByLabel("New password", { exact: true }).fill("Another-pass-2027");
  await page.getByLabel("Repeat new password").fill("Another-pass-2027");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(formAlert(page)).toHaveText("This link is invalid or has expired. Ask for a new one.");

  await page.goto("/login");
  await submitLogin(page, user, SEED_PASSWORD);
  await expect(formAlert(page)).toHaveText("Wrong username or password.");
  await submitLogin(page, user, "River-stone-2027");
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByText(`Signed in as ${user}`)).toBeVisible();
});

test("lockout after repeated wrong passwords shows the wait message", async ({ page, request }) => {
  const user = `qa-lock-${RUN}`;
  await newUser(request, "city-grammar", user, SEED_PASSWORD);
  await openLogin(page, "city-grammar");
  // Wrong passwords until the API locks the account (5 tries; the message appears once it is locked).
  for (let i = 0; i < 6; i++) {
    await submitLogin(page, user, `wrong-password-${i}`);
    const alert = formAlert(page);
    await expect(alert).toBeVisible();
    if ((await alert.textContent()) === "Too many attempts. Try again in 15 minutes.") break;
  }
  await submitLogin(page, user, SEED_PASSWORD);
  await expect(formAlert(page)).toHaveText("Too many attempts. Try again in 15 minutes.");
});
