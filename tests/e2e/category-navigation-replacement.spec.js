// Replacement for the retired compact category sidebar (compact-category-nav) and
// the retired adabiyat hub (adabiyat-hub). Both features were removed by the redesign:
// the homepage no longer renders #bookCategories, and /adabiyat is a 301 to /books
// (checked by scripts/worker-routes-check.js). Category browsing now lives in the
// catalog pills on books.html.
const { test, expect } = require("./playwright-test");
const H = require("./helpers");

test.describe("category navigation after the redesign", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
    await H.installCategoryDirectoryFixture(page);
  });

  test("the homepage no longer renders the retired category sidebar", async ({ page }) => {
    await H.openFresh(page, "/");
    await expect(page.locator("#bookCategories")).toHaveCount(0);
    await expect(page.locator("#shelfNew")).toBeAttached();
  });

  test("the catalog pills link into books.html category filters", async ({ page }) => {
    await H.openFresh(page, "/books.html");
    const pills = page.locator("#catPills .kt-cat-pill");
    await expect(pills.first()).toBeVisible();
    expect(await pills.count()).toBeGreaterThan(1);
    await expect(pills.nth(1)).toHaveAttribute("href", /category=/);
  });
});
