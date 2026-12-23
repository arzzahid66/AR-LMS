import { expect, test, type Page } from "@playwright/test";

// m1-school-ui PWA/mobile pass: read-only audit of school settings screens at 4 widths (overflow, touch targets).
const SIZES = [[360, 800], [390, 844], [768, 1024], [1280, 800]] as const;
test.skip(!!process.env.API_DOWN, "API is stopped");

const small = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("main a[href],main button,main input:not([type=hidden]),main select,main textarea,header a,header button")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const lab = el.closest("label");
      const lr = lab ? lab.getBoundingClientRect() : r;
      if (Math.max(r.height, lr.height) < 44 || Math.max(r.width, lr.width) < 44)
        out.push(`${el.tagName.toLowerCase()}:${(el.getAttribute("aria-label") || el.textContent || el.getAttribute("name") || "").trim().slice(0, 24)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return [...new Set(out)].slice(0, 8);
  });

test("school settings screens at 360/390/768/1280", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/login?school=al-noor");
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("fss-dev-pass-2026");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
  const paths = ["/admin/settings", "/admin/settings/users", "/admin/settings/users/new", "/admin/settings/roles", "/admin/settings/branches", "/admin/settings/sessions"];
  // add detail pages
  for (const [list, re] of [["/admin/settings/users", /users\/[0-9a-f-]{36}$/], ["/admin/settings/roles", /roles\/[0-9a-f-]{36}$/], ["/admin/settings/branches", /branches\/[0-9a-f-]{36}$/], ["/admin/settings/sessions", /sessions\/[0-9a-f-]{36}$/]] as const) {
    await page.goto(list);
    const hrefs = await page.locator("main a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
    const h = hrefs.find((x) => re.test(x));
    if (h) paths.push(h);
  }
  const report: string[] = [];
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    for (const p of paths) {
      await page.goto(p);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const s = await small(page);
      if (sw > 0 || (w <= 390 && s.length)) report.push(`${w} ${p.replace("/admin/settings", "")}: overflow=${sw} small=${s.join(" | ")}`);
    }
  }
  console.log("REPORT\n" + report.join("\n"));
});
