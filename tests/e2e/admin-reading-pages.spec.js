const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");
const { makePdf } = require("./make-pdf");

test.describe("new admin: choosing pages before upload", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  const rp = (page, name) => page.locator('#readingFlow [data-rp="' + name + '"]');
  const grid = (page) => page.locator('#readingFlow [data-rp="grid"] .rp-tile');
  const suspects = (page) => page.locator('#readingFlow [data-rp="sgrid"] .rp-tile');
  const next = (page) => page.locator('#readingFlow [data-rf="next"]');
  const choose = async (page, pages) => {
    await installAdmin(page);
    await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
    await page.locator("#readingFlow input[type=file]").setInputFiles({ name: "test.pdf", mimeType: "application/pdf", buffer: makePdf(pages) });
    await expect(rp(page, "summary")).toContainText(pages + " بەت، 0 بەت چىقىرىۋېتىلدى");
  };
  const open = async (page, pages) => {
    await choose(page, pages);
    await rp(page, "pick").click();
    await expect(rp(page, "screen")).toBeVisible();
    await expect(grid(page)).toHaveCount(Math.min(pages, 20));
  };

  test("the upload page shows one line; delete and restore, range, blank pages and cover are in the picker", async ({ page }) => {
    await choose(page, 6);
    await expect(rp(page, "screen")).toBeHidden();
    await expect(page.locator("#readingFlow .rp-tile")).toHaveCount(0);
    await rp(page, "pick").click();
    const tiles = grid(page);
    await expect(tiles).toHaveCount(6);
    // the first non-blank page is the cover
    await expect(tiles.nth(1)).toHaveClass(/is-cover/);
    await expect(tiles.nth(1).locator("img")).toBeVisible();
    // a suspected blank page is grouped at the top for review: nothing is removed by the search itself
    await expect(suspects(page)).toHaveCount(1);
    await expect(tiles.nth(0)).toHaveClass(/is-suspect/);
    await expect(tiles.nth(0)).not.toHaveClass(/is-off/);
    await expect(rp(page, "count")).toContainText("6 بەت قالىدۇ");
    await rp(page, "review-remove").click();
    await expect(tiles.nth(0)).toHaveClass(/is-off/);
    await expect(rp(page, "suspects")).toBeHidden();
    await tiles.nth(2).locator('[data-rp="toggle"]').click();
    await expect(tiles.nth(2)).toHaveClass(/is-off/);
    await tiles.nth(2).locator('[data-rp="toggle"]').click();
    await expect(tiles.nth(2)).not.toHaveClass(/is-off/);
    await rp(page, "rangetext").fill("5-6");
    await rp(page, "range").click();
    await expect(rp(page, "count")).toContainText("3 بەت قالىدۇ");
    await tiles.nth(3).locator('[data-rp="cover"]').click();
    await expect(tiles.nth(3)).toHaveClass(/is-cover/);
    await tiles.nth(1).locator('[data-rp="zoom"]').click();
    await expect(page.locator("#readingFlow .rp-zoom img")).toBeVisible();
    await rp(page, "zclose").click();
    await expect(page.locator("#readingFlow .rp-zoom")).toHaveCount(0);
    const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
    expect(o.s).toBeLessThanOrEqual(o.c + 1);
    await rp(page, "pdone").click();
    await expect(rp(page, "screen")).toBeHidden();
    await expect(rp(page, "summary")).toContainText("6 بەت، 3 بەت چىقىرىۋېتىلدى");
    // the choices are still there when the picker is opened again
    await rp(page, "pick").click();
    await expect(tiles.nth(3)).toHaveClass(/is-cover/);
    await expect(tiles.nth(4)).toHaveClass(/is-off/);
  });

  test("the picker's cancel puts the choices back as they were", async ({ page }) => {
    await open(page, 5);
    const tiles = grid(page);
    await tiles.nth(2).locator('[data-rp="toggle"]').click();
    await rp(page, "pdone").click();
    await expect(rp(page, "summary")).toContainText("1 بەت چىقىرىۋېتىلدى");
    await rp(page, "pick").click();
    await tiles.nth(3).locator('[data-rp="cover"]').click();
    await tiles.nth(4).locator('[data-rp="toggle"]').click();
    await rp(page, "pcancel").click();
    await expect(rp(page, "summary")).toContainText("1 بەت چىقىرىۋېتىلدى");
    await rp(page, "pick").click();
    await expect(tiles.nth(2)).toHaveClass(/is-off/);
    await expect(tiles.nth(4)).not.toHaveClass(/is-off/);
    await expect(tiles.nth(3)).not.toHaveClass(/is-cover/);
    await expect(tiles.nth(1)).toHaveClass(/is-cover/);
  });

  test("deleting the cover page moves the cover to the next kept page and says so", async ({ page }) => {
    await open(page, 5);
    const tiles = grid(page);
    await tiles.nth(3).locator('[data-rp="cover"]').click();
    await rp(page, "rangetext").fill("4");
    await rp(page, "range").click();
    await expect(tiles.nth(1)).toHaveClass(/is-cover/);
    await expect(tiles.nth(3)).not.toHaveClass(/is-cover/);
    await expect(rp(page, "note")).toContainText("مۇقاۋا قالغان بىرىنچى بەتكە");
    // and when the default cover itself is deleted, the next non-blank page takes over
    await tiles.nth(1).locator('[data-rp="toggle"]').click();
    await expect(tiles.nth(2)).toHaveClass(/is-cover/);
  });

  test("all pages deleted: nothing can be sent", async ({ page }) => {
    await open(page, 3);
    await rp(page, "rangetext").fill("1-3");
    await rp(page, "range").click();
    await expect(rp(page, "count")).toContainText("ھېچ بولمىغاندا");
    await rp(page, "pdone").click();
    await expect(next(page)).toBeDisabled();
    await rp(page, "pick").click();
    await rp(page, "restore").click();
    await rp(page, "pdone").click();
    await expect(next(page)).toBeEnabled();
  });

  test("a long book: pages come 20 at a time and only a bounded number of thumbnails is kept", async ({ page }) => {
    await open(page, 130);
    const tiles = grid(page);
    // closing straight away stops the blank search, so the upload can go on
    await rp(page, "pdone").click();
    await expect(next(page)).toBeEnabled();
    await rp(page, "pick").click();
    await expect(rp(page, "scan")).toHaveText("", { timeout: 60000 });
    await expect(suspects(page)).toHaveCount(1);
    await rp(page, "review-done").click();
    for (let i = 0; i < 12 && (await tiles.count()) < 130; i += 1) {
      const before = await tiles.count();
      await tiles.nth(before - 1).scrollIntoViewIfNeeded();
      await expect.poll(() => tiles.count(), { timeout: 30000 }).toBeGreaterThan(before);
    }
    await expect(tiles).toHaveCount(130);
    for (const i of [30, 60, 90, 129]) {
      await tiles.nth(i).scrollIntoViewIfNeeded();
      await expect(tiles.nth(i).locator("img")).toBeVisible({ timeout: 30000 });
    }
    expect(await page.locator("#readingFlow .rp-pic img:not([hidden])").count()).toBeLessThanOrEqual(49);
    // pages far from the screen are freed, and drawn again when scrolled back to
    await expect(tiles.nth(2).locator("img")).toBeHidden();
    await tiles.nth(2).scrollIntoViewIfNeeded();
    await expect(tiles.nth(2).locator("img")).toBeVisible({ timeout: 30000 });
    await rp(page, "pdone").click();
    await expect(page.locator("#readingFlow .rp-pic img:not([hidden])")).toHaveCount(1);
  });
});
