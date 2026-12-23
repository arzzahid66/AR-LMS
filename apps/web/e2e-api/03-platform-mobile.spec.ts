import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";

// m1-platform-ui PWA/mobile pass: console pages at 4 widths (overflow, touch targets, no manifest). Logs in once.
const WEB = `http://platform.localhost:${process.env.PORT ?? 3200}`;
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"; // seed fixture
function code(step: number): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of SECRET) bits += A.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", key).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, "0");
}
const SIZES = [[360, 800], [390, 844], [768, 1024], [1280, 800]] as const;

test("console pages at 360/390/768/1280", async ({ browser }) => {
  test.setTimeout(180_000);
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`${WEB}/platform/login`);
  await page.setViewportSize({ width: 360, height: 800 });
  const small = async (label: string) =>
    page.evaluate(() => {
      const out: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>("a[href],button,input:not([type=hidden]),select,textarea,[role=switch],[role=checkbox]")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const lab = el.closest("label");
        const lr = lab ? lab.getBoundingClientRect() : r;
        if (Math.max(r.height, lr.height) < 44 || Math.max(r.width, lr.width) < 44)
          out.push(`${el.tagName.toLowerCase()}:${(el.getAttribute("aria-label") || el.textContent || el.getAttribute("name") || "").trim().slice(0, 24)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      return out;
    }).then((o) => (o.length ? `${label}: ${[...new Set(o)].slice(0, 8).join(" | ")}` : ""));
  const report: string[] = [];
  await page.getByLabel("Email").fill("super@fss.localhost");
  await page.getByLabel("Password").fill("fss-dev-super-2026");
  report.push(await small("login"));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForTimeout(30000 - (Date.now() % 30000) + 500); // fresh step (earlier specs use codes)
  await page.getByLabel("6-digit code").fill(code(Math.floor(Date.now() / 30000)));
  await expect(page.getByLabel("6-digit code")).toHaveAttribute("inputmode", "numeric");
  report.push(await small("login-code"));
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${WEB}/platform`, { timeout: 15_000 });
  await page.goto(`${WEB}/platform/schools`);
  const href = await page.locator('a[href^="/platform/schools/"]:not([href$="/new"])').first().getAttribute("href");
  const paths = ["/platform", "/platform/schools", "/platform/schools/new", "/platform/plans", "/platform/feature-flags", "/platform/audit", href!];
  const overflow: string[] = [];
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    for (const p of paths) {
      await page.goto(`${WEB}${p}`);
      await expect(page.locator("header")).toBeVisible();
      if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) overflow.push(`${w} ${p}`);
      if (w === 360) report.push(await small(p));
    }
  }
  // RTL + long strings do not break the layout at 360
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`${WEB}/platform/schools`);
  await page.evaluate(() => document.documentElement.setAttribute("dir", "rtl"));
  if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) overflow.push("rtl /platform/schools");
  const manifest = await page.locator('link[rel="manifest"]').count();
  console.log("SMALL TARGETS:\n" + report.filter(Boolean).join("\n"));
  console.log("OVERFLOW: " + JSON.stringify(overflow) + " MANIFEST: " + manifest);
  expect(overflow).toEqual([]);
  expect(manifest).toBe(0);
  await ctx.close();
});
