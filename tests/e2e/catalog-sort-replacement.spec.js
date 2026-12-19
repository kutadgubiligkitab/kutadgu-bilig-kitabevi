const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * Replacement for books-visit-rotation.spec.js, which tested a per-visit "discovery order"
 * sort on the legacy catalog. The redesigned catalog offers the sort options in the design
 * brief (new, price low to high, price high to low, title) and relevance for searches.
 */
const DEFAULT_SORTS = [
  ["new", "يېڭى قوشۇلغان"],
  ["priceLow", "ئەرزاندىن قىممەتكە"],
  ["priceHigh", "قىممەتتىن ئەرزانغا"],
  ["title", "كىتاب نامى"]
];

test.describe("redesigned catalog sort options", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
  });

  test("the catalog lists the four brief sorts and no discovery order", async ({ page }) => {
    await H.openFresh(page, "/books.html");
    const options = page.locator("#catSort option");
    await expect(options).toHaveCount(DEFAULT_SORTS.length);
    for (let i = 0; i < DEFAULT_SORTS.length; i += 1) {
      await expect(options.nth(i)).toHaveAttribute("value", DEFAULT_SORTS[i][0]);
      await expect(options.nth(i)).toHaveText(DEFAULT_SORTS[i][1]);
    }
    await expect(page.locator("#catSort option[value='discover']")).toHaveCount(0);
  });

  test("a search adds relevance as the first sort", async ({ page }) => {
    await H.openFresh(page, "/books.html?q=test");
    await expect(page.locator("#catSort option").first()).toHaveAttribute("value", "relevance");
  });

  test("choosing a sort writes it to the URL", async ({ page }) => {
    await H.openFresh(page, "/books.html");
    await page.locator("#catSort").selectOption("priceLow");
    await expect.poll(() => new URL(page.url()).searchParams.get("sort")).toBe("priceLow");
  });
});
