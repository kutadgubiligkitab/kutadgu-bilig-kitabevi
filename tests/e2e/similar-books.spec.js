const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * Similar Books on the redesigned book page follows main's rule (shop.js
 * detailRecommendations): same category, same subcategory first, this book
 * excluded, at most four, and never a book from another category.
 */

const CATALOG = [
  { id: 301, title: "ئاساسىي كىتاب", author: "A", price: 10, category: "رومانلار", subcategory: "تارىخىي", source: "romanlar.html", image_url: "/covers/301.jpg", is_active: true, stock: 4, stock_status: "in_stock" },
  { id: 302, title: "ئوخشاش تۈر 1", author: "B", price: 11, category: "رومانلار", subcategory: "تارىخىي", source: "romanlar.html", image_url: "/covers/302.jpg", is_active: true, stock: 4, stock_status: "in_stock" },
  { id: 303, title: "ئوخشاش تۈر 2", author: "C", price: 12, category: "رومانلار", subcategory: "باشقا", source: "romanlar.html", image_url: "/covers/303.jpg", is_active: true, stock: 4, stock_status: "in_stock" },
  { id: 304, title: "ئوخشاش تۈر 3", author: "D", price: 13, category: "رومانلار", subcategory: "تارىخىي", source: "romanlar.html", image_url: "/covers/304.jpg", is_active: true, stock: 4, stock_status: "in_stock" },
  { id: 305, title: "ئوخشاش تۈر 4", author: "E", price: 14, category: "رومانلار", subcategory: "باشقا", source: "romanlar.html", image_url: "/covers/305.jpg", is_active: true, stock: 4, stock_status: "in_stock" },
  { id: 306, title: "باشقا تۈر", author: "F", price: 15, category: "شېئىر", subcategory: "تارىخىي", source: "shéir.html", image_url: "/covers/306.jpg", is_active: true, stock: 4, stock_status: "in_stock" }
];

/*
 * The selection rule is shop.js detailRecommendations(book, limit, catalog).
 * It is checked here against a fixture catalog, so the rule is tested without
 * the live catalog. The live shelf itself is covered by book-detail-google-entry.spec.js.
 */
test.describe("similar books selection (main's rule)", () => {
  test("same category, same subcategory first, this book excluded, at most four", async ({ page }) => {
    await page.goto("/book-shell.html", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => !!(window.kutadguShop && window.kutadguShop.detailRecommendations), null, { timeout: 30_000 });
    const result = await page.evaluate((rows) => {
      const pick = (book, limit) => window.kutadguShop.detailRecommendations(book, limit, rows).map((b) => String(b.id));
      return {
        main: pick(rows[0], 4),
        other: pick(rows[5], 4),
        none: pick({ id: 999, category: "", subcategory: "" }, 4)
      };
    }, CATALOG);
    expect(result.main).toEqual(["302", "304", "303", "305"]);
    expect(result.main).not.toContain("301");
    expect(result.other).toEqual([]);
    expect(result.none).toEqual([]);
  });

  test("the redesigned shelf and its category link are in the book page markup", async ({ page }) => {
    await H.openFresh(page, "/book-shell.html");
    await expect(page.locator("#ktRelated")).toHaveCount(1);
    await expect(page.locator("#ktRelatedCovers")).toHaveCount(1);
    await expect(page.locator("#ktRelatedMeta")).toHaveCount(1);
  });
});
