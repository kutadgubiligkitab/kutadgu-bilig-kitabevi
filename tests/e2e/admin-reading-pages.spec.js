const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");
const { makePdf } = require("./make-pdf");

test.describe("new admin: choosing pages before upload", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("thumbnails, delete and restore, range, blank pages and cover choice", async ({ page }) => {
    await installAdmin(page);
    await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
    await page.locator("#readingFlow input[type=file]").setInputFiles({ name: "test.pdf", mimeType: "application/pdf", buffer: makePdf(6) });
    const tiles = page.locator("#readingFlow .rp-tile");
    await expect(tiles).toHaveCount(6);
    // the first non-blank page is the cover
    await expect(tiles.nth(1)).toHaveClass(/is-cover/);
    await expect(tiles.nth(1).locator("img")).toBeVisible();
    await page.locator('#readingFlow [data-rp="blank"]').click();
    await expect(tiles.nth(0)).toHaveClass(/is-off/);
    await tiles.nth(2).locator('[data-rp="toggle"]').click();
    await expect(tiles.nth(2)).toHaveClass(/is-off/);
    await tiles.nth(2).locator('[data-rp="toggle"]').click();
    await expect(tiles.nth(2)).not.toHaveClass(/is-off/);
    await page.locator('#readingFlow [data-rp="rangetext"]').fill("5-6");
    await page.locator('#readingFlow [data-rp="range"]').click();
    await expect(page.locator('#readingFlow [data-rp="count"]')).toContainText("3 بەت قالىدۇ");
    await tiles.nth(3).locator('[data-rp="cover"]').click();
    await expect(tiles.nth(3)).toHaveClass(/is-cover/);
    await tiles.nth(1).locator('[data-rp="zoom"]').click();
    await expect(page.locator("#readingFlow .rp-zoom img")).toBeVisible();
    await page.locator('#readingFlow [data-rp="zclose"]').click();
    await expect(page.locator("#readingFlow .rp-zoom")).toHaveCount(0);
    const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
    expect(o.s).toBeLessThanOrEqual(o.c + 1);
  });
});
