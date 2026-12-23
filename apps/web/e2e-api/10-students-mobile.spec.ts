import { expect, test, type Page } from "@playwright/test";

// m2-academics-core PWA/mobile pass: read-only audit of students / academics / staff screens at 4 widths.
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

test("students, academics, staff at 360/390/768/1280", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/login?school=al-noor");
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("fss-dev-pass-2026");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
  const paths = ["/admin/students", "/admin/students/new", "/admin/academics", "/admin/staff", "/admin/staff/new"];
  await page.goto("/admin/students", { waitUntil: "networkidle" });
  const hrefs = await page.locator("main a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
  const d = hrefs.find((x) => /students\/[0-9a-f-]{36}/.test(x));
  console.log("URL " + page.url() + " " + (await page.locator("main").innerText()).slice(0, 300).replace(/\n/g, " | "));
  if (d) paths.push(d);
  const report: string[] = [];
  let overflow = 0;
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    for (const p of paths) {
      await page.goto(p, { waitUntil: "networkidle" });
      const sw = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, ...[...document.querySelectorAll<HTMLElement>("*")].map((e) => e.scrollHeight)));
      if (w === 360 && process.env.SHOTS) await page.screenshot({ path: `../../docs/handoffs/screens/m2-academics-core/${p.replace(/[/]/g, "_").replace(/[0-9a-f-]{36}/, "id")}.png`, fullPage: true });
      const s = await small(page);
      if (sw > 0) overflow++;
      if (w === 360) report.push(`info ${p.replace(/[0-9a-f-]{36}/, ":id")}: height=${height} h1=${(await page.locator("h1").first().textContent().catch(() => ""))?.trim()}`);
      if (sw > 0 || (w <= 390 && s.length) || (w === 360 && height > 4000)) report.push(`${w} ${p.replace(/[0-9a-f-]{36}/, ":id")}: overflow=${sw} height=${height} small=${s.join(" | ")}`);
    }
  }
  console.log("REPORT\n" + report.join("\n"));
  expect(overflow).toBe(0);
});
