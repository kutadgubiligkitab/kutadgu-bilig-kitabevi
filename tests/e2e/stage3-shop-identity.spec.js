const { test, expect } = require("./playwright-test");
const H = require("./helpers");
const fs = require("fs");
const path = require("path");

test.describe("Stage 3 real shop identity", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
  });

  test("About hours address and Instagram are the real shop facts", async ({ page }) => {
    await page.goto("/about.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".kt-year")).toContainText("2013");
    await expect(page.locator("#contactHoursText")).toContainText("08:30–20:00");
    await expect(page.locator("#contactHoursText")).toContainText("10:30–18:00");
    await expect(page.locator("#contactHoursText")).toContainText("دۈشەنبە–شەنبە");
    await expect(page.locator("#contactHoursText")).toContainText("يەكشەنبە");
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const jsonHours = await page.evaluate(() => {
      const raw = [...document.querySelectorAll('script[type="application/ld+json"]')].map((el) => el.textContent).join("\n");
      const data = JSON.parse(raw);
      const store = (data["@graph"] || [data]).find((n) => n && n["@type"] === "BookStore");
      return store && store.openingHours;
    });
    expect(jsonHours).toEqual(["Mo-Sa 08:30-20:00", "Su 10:30-18:00"]);
    await page.goto("/about.html", { waitUntil: "domcontentloaded" });
    const ig = page.locator('a[href="https://www.instagram.com/kutadgu_bilig_kitabhanisi/"]').first();
    await expect(ig).toBeVisible();
    await expect(ig).toHaveAttribute("target", "_blank");
    await expect(ig).toHaveAttribute("rel", "noopener noreferrer");
    await expect(page.locator('a[href="https://wa.me/905368999888"]').first()).toBeVisible();
  });

  test("390 768 1366 have no overflow on the redesigned homepage", async ({ page }) => {
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: width === 1366 ? 900 : 844 });
      await H.openFresh(page, "/");
      await expect(page.locator(".kt-couplet")).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, String(width)).toBeLessThanOrEqual(2);
    }
  });
});
