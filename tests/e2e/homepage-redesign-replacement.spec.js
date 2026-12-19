// Replacement for the retired homepage hero overlay (home-hero-overlay). The redesigned
// homepage has no hero: it opens with the header, an accessible but visually hidden H1,
// the shelves, and the footer. This checks that structure on the stubbed homepage.
const { test, expect } = require("./playwright-test");
const H = require("./helpers");

test.describe("homepage after the redesign", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
    await H.installCategoryDirectoryFixture(page);
  });

  test("header, visually hidden H1, shelves, and footer render without a hero", async ({ page }) => {
    await H.openFresh(page, "/");
    await expect(page.locator("header.kt-header")).toBeVisible();
    await expect(page.locator("h1.kt-sr-only")).toHaveCount(1);
    await expect(page.locator("#shelfRecommended")).toBeAttached();
    await expect(page.locator("#shelfNew")).toBeAttached();
    await expect(page.locator("#shelfLiterature")).toBeAttached();
    await expect(page.locator("footer").first()).toBeAttached();
    await expect(page.locator("[class*='hero']")).toHaveCount(0);
  });

  test("the H1 is kept in the accessibility tree but not drawn", async ({ page }) => {
    await H.openFresh(page, "/");
    const box = await page.locator("h1.kt-sr-only").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height };
    });
    expect(box.w).toBeLessThanOrEqual(1);
    expect(box.h).toBeLessThanOrEqual(1);
  });
});
