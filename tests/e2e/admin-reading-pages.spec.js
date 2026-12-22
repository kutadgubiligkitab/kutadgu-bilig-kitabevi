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
    // a suspected blank page is only shown for review: nothing is removed by the search itself
    await page.locator('#readingFlow [data-rp="blank"]').click();
    await expect(tiles.nth(0)).toHaveClass(/is-suspect/);
    await expect(tiles.nth(0)).not.toHaveClass(/is-off/);
    await expect(tiles.nth(1)).toBeHidden();
    await expect(page.locator('#readingFlow [data-rp="count"]')).toContainText("6 بەت قالىدۇ");
    await page.locator('#readingFlow [data-rp="review-remove"]').click();
    await expect(tiles.nth(0)).toHaveClass(/is-off/);
    await expect(tiles.nth(1)).toBeVisible();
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

  const open = async (page, pages) => {
    await installAdmin(page);
    await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
    await page.locator("#readingFlow input[type=file]").setInputFiles({ name: "test.pdf", mimeType: "application/pdf", buffer: makePdf(pages) });
    await expect(page.locator("#readingFlow .rp-tile")).toHaveCount(pages);
  };

  test("deleting the cover page moves the cover to the next kept page and says so", async ({ page }) => {
    await open(page, 5);
    const tiles = page.locator("#readingFlow .rp-tile");
    await tiles.nth(3).locator('[data-rp="cover"]').click();
    await tiles.nth(3).locator('[data-rp="toggle"]').click();
    await expect(tiles.nth(1)).toHaveClass(/is-cover/);
    await expect(tiles.nth(3)).not.toHaveClass(/is-cover/);
    await expect(page.locator('#readingFlow [data-rp="note"]')).toContainText("مۇقاۋا قالغان بىرىنچى بەتكە");
    // and when the default cover itself is deleted, the next non-blank page takes over
    await tiles.nth(1).locator('[data-rp="toggle"]').click();
    await expect(tiles.nth(2)).toHaveClass(/is-cover/);
  });

  test("all pages deleted: nothing can be sent", async ({ page }) => {
    await open(page, 3);
    await page.locator('#readingFlow [data-rp="rangetext"]').fill("1-3");
    await page.locator('#readingFlow [data-rp="range"]').click();
    await expect(page.locator('#readingFlow [data-rp="count"]')).toContainText("ھېچ بولمىغاندا");
    await expect(page.locator('#readingFlow [data-rf="next"]')).toBeDisabled();
    await page.locator('#readingFlow [data-rp="restore"]').click();
    await expect(page.locator('#readingFlow [data-rf="next"]')).toBeEnabled();
  });

  test("a long book: search blocks Next, and only a bounded number of thumbnails is kept", async ({ page }) => {
    await open(page, 130);
    const next = page.locator('#readingFlow [data-rf="next"]');
    await page.locator('#readingFlow [data-rp="blank"]').click();
    await expect(next).toBeDisabled();
    await expect(page.locator('#readingFlow [data-rp="note"]')).toContainText("بوش بولۇشى مۇمكىن", { timeout: 60000 });
    await expect(next).toBeEnabled();
    await page.locator('#readingFlow [data-rp="review-done"]').click();
    const drawn = () => page.locator("#readingFlow .rp-pic img:not([hidden])").count();
    for (const i of [30, 60, 90, 129]) {
      await page.locator("#readingFlow .rp-tile").nth(i).scrollIntoViewIfNeeded();
      await expect(page.locator("#readingFlow .rp-tile").nth(i).locator("img")).toBeVisible({ timeout: 30000 });
    }
    expect(await drawn()).toBeLessThanOrEqual(49);
    // scrolling back draws an evicted page again
    await page.locator("#readingFlow .rp-tile").nth(2).scrollIntoViewIfNeeded();
    await expect(page.locator("#readingFlow .rp-tile").nth(2).locator("img")).toBeVisible({ timeout: 30000 });
  });
});
