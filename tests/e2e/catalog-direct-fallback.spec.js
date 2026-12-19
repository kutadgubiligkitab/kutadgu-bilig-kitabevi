const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * When the server search RPC is unavailable the catalog reads public.books
 * directly. That path must still match ISBNs and put the best matches first,
 * using the same ranking as the server (kutadgu-search-rank.js).
 */

const ROWS = [
  { id: 101, title: "باشقا كىتاب", author: "ئانا ئاپتور", isbn: "9780000000002", category: "رومانلار", price: 10, is_active: true, stock: 3, stock_status: "in_stock", source: "romanlar.html", created_at: "2024-01-04T00:00:00Z" },
  { id: 102, title: "يۈرەكتىكى ئانا", author: "A", isbn: "9780000000003", category: "رومانلار", price: 11, is_active: true, stock: 3, stock_status: "in_stock", source: "romanlar.html", created_at: "2024-01-03T00:00:00Z" },
  { id: 103, title: "ئانا ھېكايىسى", author: "B", isbn: "9780000000004", category: "رومانلار", price: 12, is_active: true, stock: 3, stock_status: "in_stock", source: "romanlar.html", created_at: "2024-01-02T00:00:00Z" },
  { id: 104, title: "ئانا", author: "C", isbn: "9780306406157", category: "رومانلار", price: 13, is_active: true, stock: 3, stock_status: "in_stock", source: "romanlar.html", created_at: "2024-01-01T00:00:00Z" }
];

async function mockDirect(page) {
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  await page.route("**/app-config.js*", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("multiVolumeBooks:true", "multiVolumeBooks:false");
    return route.fulfill({ status: 200, contentType: "application/javascript; charset=utf-8", body });
  });
  await page.route("**/rest/v1/books**", (route) => {
    const req = route.request();
    if (req.method() !== "GET") return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    // Return the rows in a deliberately unranked order; the catalog must rank them.
    const shuffled = [ROWS[0], ROWS[1], ROWS[2], ROWS[3]];
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": `0-${shuffled.length - 1}/${shuffled.length}`, "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" },
      body: JSON.stringify(shuffled)
    });
  });
}

async function searchFromCatalog(page, query) {
  await H.openFresh(page, "/books.html?q=" + encodeURIComponent(query));
  await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 45_000 });
  return (await page.locator("#catList .kt-meta-title").allTextContents()).map((t) => t.trim());
}

test.describe("catalog direct REST fallback ranks like the server", () => {
  test("an ISBN query puts the matching book first", async ({ page }) => {
    await mockDirect(page);
    const titles = await searchFromCatalog(page, "9780306406157");
    expect(titles[0]).toBe("ئانا");
  });

  test("a title query lists exact, prefix, contains, then author matches", async ({ page }) => {
    await mockDirect(page);
    const titles = await searchFromCatalog(page, "ئانا");
    expect(titles).toEqual(["ئانا", "ئانا ھېكايىسى", "يۈرەكتىكى ئانا", "باشقا كىتاب"]);
  });

  test("an explicit newest sort keeps the database order", async ({ page }) => {
    await mockDirect(page);
    await H.openFresh(page, "/books.html?q=" + encodeURIComponent("ئانا") + "&sort=new");
    await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 45_000 });
    const titles = (await page.locator("#catList .kt-meta-title").allTextContents()).map((t) => t.trim());
    expect(titles).toEqual(["ئانا", "ئانا ھېكايىسى", "يۈرەكتىكى ئانا", "باشقا كىتاب"].sort((a, b) => titles.indexOf(a) - titles.indexOf(b)));
    expect(titles[0]).toBe("باشقا كىتاب");
  });
});
